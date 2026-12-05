//! 字幕解析与编码解码：`srt` / `vtt` / 带时间轴的纯文本。
//!
//! 这里只负责「字节 → 文本 → 句子列表」，不碰数据库；入库、替换与绑定在命令层完成。
//! 解析尽量容错：BOM、CRLF、缺序号、空行、毫秒位数不齐、时间重叠都不应导致整体失败。

use crate::error::AppError;
use encoding_rs::{Encoding, GB18030, UTF_8};

/// 单句字幕：起止毫秒与文本（可多行）。
#[derive(Debug, Clone, PartialEq)]
pub struct Cue {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

/// 解码结果：文本、实际使用的编码标签、是否疑似乱码。
#[derive(Debug, Clone)]
pub struct Decoded {
    pub text: String,
    pub encoding: String,
    pub suspect: bool,
}

/// 是否为支持的字幕扩展名（忽略大小写）。
pub fn is_supported_extension(ext: &str) -> bool {
    matches!(ext.to_ascii_lowercase().as_str(), "srt" | "vtt" | "txt")
}

/// 扩展名 → 格式化标签，未知扩展名按 srt 处理（调用方已先校验）。
pub fn format_of(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "vtt" => "vtt",
        "txt" => "txt",
        _ => "srt",
    }
}

/// 解码字幕字节。`forced` 为 `Some("utf-8" | "gbk")` 时按用户选择解码，
/// 为 `None` 时先看 BOM 与 UTF-8，再交给 chardetng 猜测。
pub fn decode(bytes: &[u8], forced: Option<&str>) -> Result<Decoded, AppError> {
    if bytes.is_empty() {
        return Err(AppError::invalid("字幕文件是空的"));
    }

    if let Some(name) = forced {
        let (encoding, label) = match name.to_ascii_lowercase().as_str() {
            "utf-8" | "utf8" => (UTF_8, "utf-8".to_string()),
            "gbk" | "gb18030" => (GB18030, "gbk".to_string()),
            other => return Err(AppError::invalid(format!("不支持的编码：{other}"))),
        };
        let mut decoded = finish(encoding.decode(bytes), &label);
        // 本来是合法 UTF-8、却按别的编码解出不同文字，基本可以判定是选错了编码。
        if label != "utf-8" {
            if let Ok(utf8_text) = std::str::from_utf8(bytes) {
                if utf8_text != decoded.text {
                    decoded.suspect = true;
                }
            }
        }
        return Ok(decoded);
    }

    // UTF-8 BOM 优先按 UTF-8 处理。
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Ok(finish(UTF_8.decode(bytes), "utf-8"));
    }

    // 能按 UTF-8 严格解出来就是 UTF-8，避免检测器把短文本误判成 GBK。
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Ok(Decoded {
            text: text.to_string(),
            encoding: "utf-8".to_string(),
            suspect: false,
        });
    }

    let mut detector =
        chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(bytes, true);
    let guessed: &'static Encoding =
        detector.guess(None, chardetng::Utf8Detection::Allow);
    // GBK / GB18030 统一用 GB18030 解码（GBK 的超集），标签仍写 gbk。
    let (encoding, label) = if guessed == GB18030 || guessed == encoding_rs::GBK {
        (GB18030, "gbk".to_string())
    } else {
        (guessed, guessed.name().to_ascii_lowercase())
    };
    Ok(finish(encoding.decode(bytes), &label))
}

fn finish(decoded: (std::borrow::Cow<'_, str>, &'static Encoding, bool), label: &str) -> Decoded {
    let (cow, _, had_errors) = decoded;
    let mut text = cow.into_owned();
    // 去掉残留的 BOM 字符，否则第一条时间会被判成未知行。
    if text.starts_with('\u{feff}') {
        text.remove(0);
    }
    let suspect = had_errors || text.contains('\u{FFFD}');
    Decoded {
        text,
        encoding: label.to_string(),
        suspect,
    }
}

/// 把文本解析成句子列表。`format` 为 `srt` / `vtt` / `txt`。
pub fn parse(text: &str, format: &str) -> Result<Vec<Cue>, AppError> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut cues = if format == "txt" {
        parse_txt(&normalized)
    } else {
        parse_blocks(&normalized, format == "vtt")
    };

    // 容错：结束时间早于开始时间时按单点处理；统一按起点排序，便于高亮二分查找。
    for cue in cues.iter_mut() {
        if cue.end_ms < cue.start_ms {
            cue.end_ms = cue.start_ms;
        }
    }
    cues.sort_by_key(|cue| cue.start_ms);
    cues.retain(|cue| !cue.text.trim().is_empty());

    if cues.is_empty() {
        return Err(AppError::invalid("未解析到有效字幕"));
    }
    Ok(cues)
}

/// 带时间轴的纯文本：一行一句，文本跟在时间后面，不存在「后续行属于同一句」。
fn parse_txt(text: &str) -> Vec<Cue> {
    let mut cues = Vec::new();
    for raw in text.split('\n') {
        let line = raw.trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            continue;
        }
        if let Some((start, end, inline)) = parse_timing_line(line) {
            let content = inline.trim();
            if !content.is_empty() {
                cues.push(Cue {
                    start_ms: start,
                    end_ms: end,
                    text: content.to_string(),
                });
            }
        }
    }
    cues
}

/// 以「时间行 + 若干文本行」为单位扫描。缺序号、多余空行都能跳过。
fn parse_blocks(text: &str, is_vtt: bool) -> Vec<Cue> {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut cues: Vec<Cue> = Vec::new();
    let mut index = 0;

    while index < lines.len() {
        let line = lines[index].trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            index += 1;
            continue;
        }

        // VTT 的元数据块（WEBVTT / NOTE / STYLE / REGION）整块跳过。
        if is_vtt
            && (line.starts_with("WEBVTT")
                || line.starts_with("NOTE")
                || line.starts_with("STYLE")
                || line.starts_with("REGION"))
        {
            index += 1;
            while index < lines.len() && !lines[index].trim().is_empty() {
                index += 1;
            }
            continue;
        }

        if let Some((start, end, inline)) = parse_timing_line(line) {
            let mut body: Vec<String> = Vec::new();
            // VTT 时间行尾巴是 cue 设置（align:start 等），不能当正文。
            if !is_vtt && !inline.is_empty() {
                body.push(inline.to_string());
            }
            index += 1;
            while index < lines.len() && !lines[index].trim().is_empty() {
                body.push(lines[index].trim_end().to_string());
                index += 1;
            }
            let content = body.join("\n").trim().to_string();
            if !content.is_empty() {
                cues.push(Cue {
                    start_ms: start,
                    end_ms: end,
                    text: content,
                });
            }
            continue;
        }

        // 序号行、注释或未知行：跳过。
        index += 1;
    }

    cues
}

/// 解析 `00:00:01,000 --> 00:00:03,000`、`00:01.000 --> 00:02.000 align:start`、
/// `00:01:23,450 → 00:01:26,100 正文` 这几种时间行，返回起止时间与行尾剩余内容。
fn parse_timing_line(line: &str) -> Option<(i64, i64, &str)> {
    let (left, right) = if let Some(pos) = line.find("-->") {
        (&line[..pos], &line[pos + 3..])
    } else if let Some(pos) = line.find('→') {
        (&line[..pos], &line[pos + '→'.len_utf8()..])
    } else {
        return None;
    };

    let start = parse_time(left)?;
    let right = right.trim();
    let end_token_len = right.find(char::is_whitespace).unwrap_or(right.len());
    let end = parse_time(&right[..end_token_len])?;
    let rest = right[end_token_len..].trim();
    Some((start, end, rest))
}

/// 解析时间戳，支持 `hh:mm:ss[,.]mmm`、`mm:ss[,.]mmm`，毫秒 1–3 位均可。
fn parse_time(raw: &str) -> Option<i64> {
    let raw = raw
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim();
    if raw.is_empty() {
        return None;
    }

    let (clock, fraction) = match raw.find(|c| c == ',' || c == '.') {
        Some(pos) => (&raw[..pos], &raw[pos + 1..]),
        None => (raw, ""),
    };

    let parts: Vec<&str> = clock.split(':').collect();
    let (hours, minutes, seconds) = match parts.as_slice() {
        [h, m, s] => (
            h.trim().parse::<i64>().ok()?,
            m.trim().parse::<i64>().ok()?,
            s.trim().parse::<i64>().ok()?,
        ),
        [m, s] => (
            0,
            m.trim().parse::<i64>().ok()?,
            s.trim().parse::<i64>().ok()?,
        ),
        _ => return None,
    };
    if minutes >= 60 || seconds >= 60 {
        return None;
    }

    let mut millis = 0i64;
    if !fraction.is_empty() {
        let digits: String = fraction
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if digits.is_empty() {
            return None;
        }
        let value: i64 = digits.parse().ok()?;
        millis = match digits.len() {
            1 => value * 100,
            2 => value * 10,
            3 => value,
            // 超过 3 位时截断到毫秒。
            len => value / 10i64.pow((len - 3) as u32),
        };
    }

    Some(hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// D-42 性能验收：10 万句 srt 的解析耗时（解析在命令线程上跑，直接决定加载白屏时长）。
    /// 用 `cargo test --release -- --ignored --nocapture perf_parse_100k` 手动跑。
    #[test]
    #[ignore = "性能验收用，手动执行"]
    fn perf_parse_100k_srt() {
        use std::time::Instant;

        let mut raw = String::with_capacity(17 * 1024 * 1024);
        for i in 0..100_000 {
            let start = i * 3;
            raw.push_str(&format!(
                "{}\n{:02}:{:02}:{:02},000 --> {:02}:{:02}:{:02},600\n这是用于性能验收的一句中文字幕，长度接近真实素材里的常规句长。\n\n",
                i + 1,
                start / 3600,
                (start % 3600) / 60,
                start % 60,
                start / 3600,
                (start % 3600) / 60,
                start % 60,
            ));
        }

        let parse_start = Instant::now();
        let cues = parse(&raw, "srt").unwrap();
        let parse_cost = parse_start.elapsed();

        println!(
            "10 万句 srt：{:.1} MB / 解析 {:?} / {} 句",
            raw.len() as f64 / 1024.0 / 1024.0,
            parse_cost,
            cues.len()
        );

        assert_eq!(cues.len(), 100_000);
        assert!(
            parse_cost.as_millis() < 2_000,
            "10 万句解析应低于 2 秒，实际 {:?}",
            parse_cost
        );
    }

    #[test]
    fn parses_standard_srt_with_bom_and_crlf() {
        let raw = "\u{feff}1\r\n00:00:01,000 --> 00:00:02,500\r\nHello\r\n\r\n\
                   2\r\n00:00:03,000 --> 00:00:04,000\r\nWorld\r\n";
        let cues = parse(raw, "srt").unwrap();
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 1000);
        assert_eq!(cues[0].end_ms, 2500);
        assert_eq!(cues[0].text, "Hello");
        assert_eq!(cues[1].start_ms, 3000);
    }

    #[test]
    fn parses_srt_without_index_numbers() {
        let raw = "00:00:01.000 --> 00:00:02.000\n第一句\n\n\
                   00:00:02.000 --> 00:00:03.000\n第二句\n";
        let cues = parse(raw, "srt").unwrap();
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[1].text, "第二句");
    }

    #[test]
    fn parses_vtt_with_header_note_and_settings() {
        let raw = "WEBVTT\n\nNOTE 这是一段注释\n不要当成字幕\n\n\
                   00:01.000 --> 00:02.000 align:start position:10%\nHello VTT\n\n\
                   00:02.000 --> 00:03.000\nSecond\n";
        let cues = parse(raw, "vtt").unwrap();
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 1000);
        assert_eq!(cues[0].text, "Hello VTT");
    }

    #[test]
    fn parses_timeline_txt_with_arrow_and_inline_text() {
        let raw = "00:01:23,450 → 00:01:26,100 第一句\n\
                   00:01:26,100 → 00:01:28,000 第二句\n";
        let cues = parse(raw, "txt").unwrap();
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 83_450);
        assert_eq!(cues[0].end_ms, 86_100);
        assert_eq!(cues[0].text, "第一句");
    }

    #[test]
    fn tolerates_uneven_millisecond_digits() {
        let raw = "1\n00:00:01,5 --> 00:00:02,50\nA\n\n\
                   2\n00:00:02,050 --> 00:00:03,1234\nB\n";
        let cues = parse(raw, "srt").unwrap();
        assert_eq!(cues[0].start_ms, 1500);
        assert_eq!(cues[0].end_ms, 2500);
        assert_eq!(cues[1].start_ms, 2050);
        assert_eq!(cues[1].end_ms, 3123);
    }

    #[test]
    fn tolerates_overlap_and_reversed_end() {
        let raw = "1\n00:00:05,000 --> 00:00:04,000\n反向\n\n\
                   2\n00:00:04,500 --> 00:00:06,000\n重叠\n";
        let cues = parse(raw, "srt").unwrap();
        assert_eq!(cues.len(), 2);
        // 排序后 4.5s 的那条在前；反向的那条结束时间被拉齐到起点。
        assert_eq!(cues[0].start_ms, 4500);
        assert_eq!(cues[1].start_ms, 5000);
        assert_eq!(cues[1].end_ms, 5000);
    }

    #[test]
    fn rejects_empty_and_garbage() {
        assert!(parse("", "srt").is_err());
        assert!(parse("这不是字幕\n只是普通文本", "srt").is_err());
    }

    #[test]
    fn keeps_multiline_text_and_skips_blank_lines() {
        let raw = "\n\n1\n00:00:01,000 --> 00:00:03,000\n第一行\n第二行\n\n\n";
        let cues = parse(raw, "srt").unwrap();
        assert_eq!(cues.len(), 1);
        assert_eq!(cues[0].text, "第一行\n第二行");
    }

    #[test]
    fn decodes_gbk_and_utf8_with_bom() {
        let (gbk_bytes, _, _) = GB18030.encode("中文字幕测试");
        let decoded = decode(&gbk_bytes, None).unwrap();
        assert_eq!(decoded.encoding, "gbk");
        assert_eq!(decoded.text, "中文字幕测试");
        assert!(!decoded.suspect);

        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice("字幕".as_bytes());
        let decoded = decode(&with_bom, None).unwrap();
        assert_eq!(decoded.text, "字幕");
        assert!(!decoded.suspect);
    }

    #[test]
    fn forced_encoding_can_look_wrong() {
        // UTF-8 的中文按 GBK 解会得到替换符，用于提示用户切回。
        let decoded = decode("中文字幕".as_bytes(), Some("gbk")).unwrap();
        assert!(decoded.suspect);
    }
}