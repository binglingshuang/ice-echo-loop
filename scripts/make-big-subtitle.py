"""生成大字幕文件，供 D-42 性能验收使用（10 万句）。

用法：
  py -3 scripts/make-big-subtitle.py                 # 默认 10 万句 -> perf-100k.srt
  py -3 scripts/make-big-subtitle.py 5000 my.srt     # 指定句数与输出文件

每句 3 秒（2.6 秒文字 + 0.4 秒间隔），100000 句约 83 小时时间轴、11 MB 左右，
用于检查「列表滚动是否卡顿」「读取时是否有加载提示」。
"""

import sys

lines = int(sys.argv[1]) if len(sys.argv) > 1 else 100_000
out = sys.argv[2] if len(sys.argv) > 2 else "perf-100k.srt"

TEXT = "这是用于性能验收的一句中文字幕，长度接近真实素材里的常规句长，用来观察列表滚动与高亮跟随。"


def stamp(ms: int) -> str:
    hours, ms = divmod(ms, 3_600_000)
    minutes, ms = divmod(ms, 60_000)
    seconds, ms = divmod(ms, 1_000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{ms:03d}"


with open(out, "w", encoding="utf-8", newline="\n") as handle:
    for index in range(lines):
        start = index * 3_000
        handle.write(f"{index + 1}\n{stamp(start)} --> {stamp(start + 2_600)}\n{TEXT}\n\n")

print(f"wrote {out}: {lines} cues")