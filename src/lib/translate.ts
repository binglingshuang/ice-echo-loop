/**
 * 逐句翻译（桌面端）：把当前句整理成纯文本 → 复制到剪贴板 → 用用户配好的
 * 网址模板拼出目标地址 → 交给系统默认浏览器。复制与打开是同一个动作。
 *
 * 语言方向不在这里判断：模板里自带方向（如 DeepL 的 `#en/zh/`），
 * 应用只负责把 `{text}` 替换成当前句。
 */

/** 字幕里常见的行内标记：`<i>`、`<font color="#fff">`。 */
const HTML_TAG = /<[^>]*>/g;
/** ASS/SSA 的花括号覆盖码：`{\an8}`、`{\pos(1,2)}`。 */
const ASS_OVERRIDE = /\{\\[^}]*\}/g;

/**
 * 拼出来的地址超过这个长度就退化成「只开站点首页」：
 * Windows 走 ShellExecute 打开浏览器，过长的命令行并不可靠。
 */
export const MAX_TRANSLATE_URL = 2000;

/**
 * 句子 → 可直接粘到翻译框的文本：去掉行内标记，换行压成单空格。
 * 说话人前缀、音效标注（`♪`、`[MUSIC]`）保留，是否解释由使用者决定。
 */
export function cleanCueText(text: string): string {
  return text
    .replace(HTML_TAG, "")
    .replace(ASS_OVERRIDE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 模板是否可用：非空且是 http(s) 地址。 */
export function isUsableTemplate(template: string): boolean {
  return /^https?:\/\/\S+$/i.test(template.trim());
}

export interface TranslateTarget {
  url: string;
  /** 地址没带上句子（模板没有 `{text}`，或句子太长），需要手动粘贴。 */
  degraded: boolean;
}

/**
 * 用模板拼目标地址；模板不可用时返回 `null`。
 * `{text}` 出现多次会全部替换（个别站点把关键词同时放进 path 和 query）。
 */
export function buildTranslateUrl(
  template: string,
  text: string,
): TranslateTarget | null {
  const tpl = template.trim();
  if (!isUsableTemplate(tpl)) {
    return null;
  }
  if (!tpl.includes("{text}")) {
    return { url: tpl, degraded: true };
  }
  const url = tpl.split("{text}").join(encodeURIComponent(text));
  if (url.length > MAX_TRANSLATE_URL) {
    return { url: tpl.split("{text}").join(""), degraded: true };
  }
  return { url, degraded: false };
}

/**
 * 交给系统默认浏览器。`pnpm dev` 的纯浏览器调试没有 Tauri 内核，
 * invoke 会直接抛错，这里退回 `window.open`，两种环境都能验证交互。
 */
export async function openInBrowser(url: string): Promise<void> {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  } catch (err) {
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (!opened) {
      throw err instanceof Error ? err : new Error("打开浏览器失败");
    }
  }
}

/**
 * 写剪贴板。WebView 里 `navigator.clipboard` 偶尔因焦点问题被拒，
 * 失败时用隐藏 textarea + execCommand 兜底一次。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 落到下面的兜底。
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
