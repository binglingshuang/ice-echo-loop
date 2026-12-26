import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Captions,
  Copy,
  FolderOpen,
  HardDrive,
  Info,
  Keyboard,
  Languages,
  Palette,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { fsApi, mediaApi, type StorageInfo } from "../api";
import { SPEED_PRESETS, clampSpeed, formatSpeed } from "../lib/loop";
import { isAndroid } from "../lib/platform";
import {
  buildTranslateUrl,
  isUsableTemplate,
  openInBrowser,
} from "../lib/translate";
import { COMPACT_QUERY, useMediaQuery } from "../lib/useMediaQuery";
import { useImportStore } from "../ui/importStore";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Segmented } from "../ui/Segmented";
import { Select } from "../ui/Select";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";
import { toast } from "../ui/toast";
import { resetPrefs, setPref, usePref } from "../ui/prefsStore";

const APP_VERSION = __APP_VERSION__;

function formatBuildTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type SectionId =
  | "playback"
  | "subtitle"
  | "translate"
  | "appearance"
  | "storage"
  | "shortcuts"
  | "about";

/** 翻译只在桌面端提供，Android 不显示这一组。 */
const SECTIONS: { id: SectionId; label: string; icon: typeof Play }[] = (
  [
    { id: "playback", label: "播放", icon: Play },
    { id: "subtitle", label: "字幕", icon: Captions },
    { id: "translate", label: "翻译", icon: Languages },
    { id: "appearance", label: "外观", icon: Palette },
    { id: "storage", label: "存储与隐私", icon: HardDrive },
    { id: "shortcuts", label: "快捷键", icon: Keyboard },
    { id: "about", label: "关于", icon: Info },
  ] satisfies { id: SectionId; label: string; icon: typeof Play }[]
).filter((section) => section.id !== "translate" || !isAndroid());

const SPEED_OPTIONS = SPEED_PRESETS.map((value) => ({
  value: String(value),
  label: formatSpeed(value),
}));

const ENCODING_OPTIONS = [
  { value: "auto", label: "自动识别" },
  { value: "utf-8", label: "UTF-8" },
  { value: "gbk", label: "GBK" },
];

const THEME_OPTIONS = [
  { value: "system", label: "跟随系统" },
  { value: "dark", label: "深色" },
  { value: "light", label: "浅色" },
];

const FONT_OPTIONS = [
  { value: "small", label: "小" },
  { value: "medium", label: "中" },
  { value: "large", label: "大" },
];

/** 翻译网址预设：只负责把常见站点的地址填进输入框，语言方向可在框里改。 */
const TRANSLATE_PRESETS = [
  { value: "", label: "选择预设…" },
  {
    value: "https://www.deepl.com/translator#en/zh/{text}",
    label: "DeepL（英 → 中）",
  },
  {
    value:
      "https://translate.google.com/?sl=en&tl=zh-CN&op=translate&text={text}",
    label: "Google 翻译（英 → 中）",
  },
  {
    value: "https://fanyi.youdao.com/result?word={text}&lang=en",
    label: "有道翻译（英 → 中）",
  },
];

const SHORTCUTS: { action: string; keys: string[] }[] = [
  { action: "播放 / 暂停", keys: ["Space"] },
  { action: "后退 / 前进 3 秒", keys: ["←", "→"] },
  { action: "上一句 / 下一句", keys: ["↑", "↓"] },
  { action: "调整语速", keys: ["[", "]"] },
  { action: "切换循环模式", keys: ["L"] },
  { action: "设 A 点 / 设 B 点", keys: ["A", "B"] },
  { action: "清除 A-B 区间", keys: ["X"] },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 MB";
  }
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`;
  }
  const mb = bytes / 1024 ** 2;
  return mb >= 0.1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatOffset(value: number): string {
  const seconds = value / 1000;
  return `${seconds >= 0 ? "+" : ""}${seconds.toFixed(1)} s`;
}

interface RowProps {
  name: string;
  desc: string;
  children: React.ReactNode;
  /** 控件占满剩余宽度（滑杆类）。 */
  grow?: boolean;
}

function Row({ name, desc, children, grow = false }: RowProps) {
  return (
    <div className="set-row">
      <div className="set-row-info">
        <div className="set-row-name">{name}</div>
        <div className="set-row-desc">{desc}</div>
      </div>
      <div className={`set-row-control${grow ? " grow" : ""}`}>{children}</div>
    </div>
  );
}

interface PanelProps {
  id: SectionId;
  title: string;
  desc: string;
  icon: typeof Play;
  registerRef: (id: SectionId, node: HTMLElement | null) => void;
  children: React.ReactNode;
}

function Panel({ id, title, desc, icon: Icon, registerRef, children }: PanelProps) {
  return (
    <section
      className="set-panel"
      id={`set-${id}`}
      ref={(node) => registerRef(id, node)}
    >
      <div className="set-panel-head">
        <div className="set-panel-title">
          <Icon size={16} />
          <span>{title}</span>
        </div>
        <div className="set-panel-desc">{desc}</div>
      </div>
      {children}
    </section>
  );
}

export function SettingsPage() {
  // 所有偏好走统一 store：改动即时生效，300ms 去抖落库。
  const speed = usePref("playback.speed");
  const remember = usePref("playback.remember_position") !== "false";
  const gap = Number(usePref("playback.sentence_gap_ms"));
  const showSub = usePref("subtitle.show") !== "false";
  const encoding = usePref("subtitle.encoding");
  const offset = Number(usePref("subtitle.offset_ms"));
  const autoFollow = usePref("subtitle.auto_follow") !== "false";
  const collapseOnTap = usePref("subtitle.drawer_collapse_on_tap") !== "false";
  const theme = usePref("appearance.theme");
  const fontSize = usePref("subtitle.font_size");
  const translateUrl = usePref("translate.url_template");

  const [active, setActive] = useState<SectionId>("playback");
  const panelsRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useRef<Partial<Record<SectionId, HTMLElement | null>>>({});
  // 手机（<960）：横向标签 + 单列，一次只显示一组，不再靠滚动定位（M-11）
  const compact = useMediaQuery(COMPACT_QUERY);

  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [mediaCount, setMediaCount] = useState<number | null>(null);
  const [busy, setBusy] = useState<"cache" | "reset" | "datadir" | "media" | null>(
    null,
  );
  const [confirm, setConfirm] = useState<
    "cache" | "reset" | "clearMedia" | "clearMediaFinal" | null
  >(null);
  /** 已选好、等待二次确认的新数据目录。 */
  const [pendingDataDir, setPendingDataDir] = useState<string | null>(null);
  const bumpImport = useImportStore((state) => state.bump);

  function registerSection(id: SectionId, node: HTMLElement | null) {
    sectionRefs.current[id] = node;
  }

  async function refreshStorage() {
    try {
      const [info, counts] = await Promise.all([
        fsApi.storageInfo(),
        mediaApi.counts().catch(() => null),
      ]);
      setStorage(info);
      if (counts) {
        setMediaCount(counts.total);
      }
    } catch {
      // 错误提示已由 api 层统一弹出。
    }
  }

  useEffect(() => {
    void refreshStorage();
  }, []);

  function handleScroll() {
    // 手机端一次只显示一组，滚动不再切换标签。
    if (compact) {
      return;
    }
    const container = panelsRef.current;
    if (!container) {
      return;
    }
    const containerTop = container.getBoundingClientRect().top;
    let current: SectionId = SECTIONS[0].id;
    for (const section of SECTIONS) {
      const node = sectionRefs.current[section.id];
      if (!node) {
        continue;
      }
      if (node.getBoundingClientRect().top - containerTop <= 40) {
        current = section.id;
      }
    }
    setActive(current);
  }

  function goToSection(id: SectionId) {
    // 手机端只显示一组：点标签直接换内容，不再滚动定位。
    if (compact) {
      setActive(id);
      return;
    }
    const node = sectionRefs.current[id];
    const container = panelsRef.current;
    if (!node || !container) {
      return;
    }
    setActive(id);
    container.scrollTo({ top: Math.max(0, node.offsetTop - 12), behavior: "smooth" });
  }

  async function clearCache() {
    setBusy("cache");
    try {
      const freed = await fsApi.clearCache();
      await refreshStorage();
      toast.success(
        freed > 0 ? `缓存已清空，释放 ${formatBytes(freed)}` : "缓存已是空状态",
      );
    } catch {
      // 错误提示已由 api 层统一弹出。
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  /** 清理全部已导入素材（M-11）：二次确认之后才走到这里。 */
  async function doClearMedia() {
    setBusy("media");
    try {
      const freed = await fsApi.clearMedia();
      await refreshStorage();
      bumpImport();
      toast.success(
        freed > 0
          ? `已清理全部素材，释放 ${formatBytes(freed)}；原文件未受影响`
          : "素材库已清空；原文件未受影响",
      );
    } catch {
      // 错误提示已由 api 层统一弹出。
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  async function doResetPrefs() {
    setBusy("reset");
    try {
      await resetPrefs();
      await refreshStorage();
      toast.success("已重置全部偏好，素材库与字幕绑定未受影响");
    } catch {
      // 错误提示已由 api 层统一弹出。
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  async function copyDataDir() {
    if (!storage) {
      return;
    }
    try {
      await navigator.clipboard.writeText(storage.dataDir);
      toast.success("数据目录路径已复制");
    } catch {
      toast.error("复制失败，请手动选择路径复制");
    }
  }

  /** 去掉末尾分隔符并统一大小写，只用于「是否同一个目录」的前端粗判。 */
  function normalizePath(path: string): string {
    return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  }

  async function pickDataDir() {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择新的数据目录",
      });
      if (typeof picked !== "string" || picked.length === 0) {
        return;
      }
      if (storage && normalizePath(picked) === normalizePath(storage.dataDir)) {
        toast.info("这已经是当前数据目录");
        return;
      }
      setPendingDataDir(picked);
    } catch {
      toast.error("无法打开目录选择框，请稍后重试");
    }
  }

  async function applyDataDir() {
    const target = pendingDataDir;
    if (!target) {
      return;
    }
    setBusy("datadir");
    try {
      await fsApi.setDataDir(target);
      toast.success("数据目录已切换，正在重启应用…");
      await fsApi.restartApp();
    } catch {
      // 错误提示已由 api 层统一弹出。
      setBusy(null);
      setPendingDataDir(null);
    }
  }

  const speedValue = String(clampSpeed(Number(speed)));
  const cacheText = storage ? formatBytes(storage.cacheBytes) : "读取中…";
  const mediaText = storage ? formatBytes(storage.mediaBytes) : "读取中…";
  const totalText = storage ? formatBytes(storage.totalBytes) : "读取中…";
  const hasMedia = (mediaCount ?? 0) > 0;
  /** 手机端一次只渲染当前分组；桌面端六组连排、靠滚动定位。 */
  const showPanel = (id: SectionId) => !compact || active === id;

  return (
    <div className={`page settings-page${compact ? " is-compact" : ""}`}>
      <div className="content-head">
        <div>
          <h1>偏好设置</h1>
          <div className="sub">
            语速、字幕、外观与存储等本机偏好 · 修改后即时生效
          </div>
        </div>
      </div>

      <div className="settings-body">
        <nav
          className={`anchor-nav${compact ? " is-tabs" : ""}`}
          aria-label="设置分组"
        >
          {SECTIONS.map((section) => {
            const Icon = section.icon;
            return (
              <button
                key={section.id}
                type="button"
                className={active === section.id ? "on" : ""}
                aria-current={active === section.id ? "true" : undefined}
                onClick={() => goToSection(section.id)}
              >
                <Icon size={compact ? 16 : 14} />
                <span>{section.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="panels" ref={panelsRef} onScroll={handleScroll}>
          {/* ===== 播放 ===== */}
          {showPanel("playback") && (
          <Panel
            id="playback"
            title="播放"
            desc="影响默认播放行为与循环练习方式"
            icon={Play}
            registerRef={registerSection}
          >
            <Row
              name="默认语速"
              desc="新建素材时使用的起始倍速，变速保持音高不变；切换素材时沿用当前语速。"
            >
              <Select
                value={speedValue}
                options={SPEED_OPTIONS}
                ariaLabel="默认语速"
                onChange={(value) => setPref("playback.speed", value)}
              />
            </Row>

            <Row
              name="记忆上次播放位置"
              desc="再次打开同一素材时，回到上次所在句子的开头。"
            >
              <Switch
                checked={remember}
                ariaLabel="记忆上次播放位置"
                onChange={(checked) =>
                  setPref("playback.remember_position", checked ? "true" : "false")
                }
              />
            </Row>

            <Row
              name="单句循环句间间隔"
              desc="两句之间停留的留白时间，便于跟读模仿；范围 0 – 500ms。"
              grow
            >
              <Slider
                value={Number.isFinite(gap) ? gap : 200}
                min={0}
                max={500}
                step={50}
                ariaLabel="单句循环句间间隔"
                format={(value) => `${value} ms`}
                onChange={(value) =>
                  setPref("playback.sentence_gap_ms", String(value))
                }
              />
            </Row>
          </Panel>
          )}

          {/* ===== 字幕 ===== */}
          {showPanel("subtitle") && (
          <Panel
            id="subtitle"
            title="字幕"
            desc="字幕显示、编码与时间轴偏移"
            icon={Captions}
            registerRef={registerSection}
          >
            <Row
              name="显示字幕"
              desc="在播放器画面下方显示当前句字幕；关闭后仅保留右侧字幕列表高亮。"
            >
              <Switch
                checked={showSub}
                ariaLabel="显示字幕"
                onChange={(checked) =>
                  setPref("subtitle.show", checked ? "true" : "false")
                }
              />
            </Row>

            <Row
              name="默认字幕编码"
              desc="加载字幕文件时优先使用的字符编码；自动识别失败时可手动切换。"
            >
              <Select
                value={encoding}
                options={ENCODING_OPTIONS}
                ariaLabel="默认字幕编码"
                onChange={(value) => setPref("subtitle.encoding", value)}
              />
            </Row>

            <Row
              name="字幕整体偏移"
              desc="修正字幕与音频不同步，按 ±0.1s 步进；负值表示字幕提前。"
              grow
            >
              <Slider
                value={Math.round((Number.isFinite(offset) ? offset : 0) / 100)}
                min={-100}
                max={100}
                step={1}
                ariaLabel="字幕整体偏移"
                format={(value) => formatOffset(value * 100)}
                onChange={(value) => setPref("subtitle.offset_ms", String(value * 100))}
              />
            </Row>

            <Row
              name="播放时自动滚动跟随"
              desc="当前句自动滚动到字幕列表中部；手动滚动后暂停跟随 3 秒再恢复。"
            >
              <Switch
                checked={autoFollow}
                ariaLabel="自动滚动跟随"
                onChange={(checked) =>
                  setPref("subtitle.auto_follow", checked ? "true" : "false")
                }
              />
            </Row>

            <Row
              name="点句子后收起字幕抽屉"
              desc="只在手机竖屏生效：字幕列表展开到 90% 时，点一句跳过去后自动收回 45%，方便看画面。"
            >
              <Switch
                checked={collapseOnTap}
                ariaLabel="点句子后收起字幕抽屉"
                onChange={(checked) =>
                  setPref(
                    "subtitle.drawer_collapse_on_tap",
                    checked ? "true" : "false",
                  )
                }
              />
            </Row>
          </Panel>
          )}

          {/* ===== 翻译 ===== */}
          {!isAndroid() && showPanel("translate") && (
          <Panel
            id="translate"
            title="翻译"
            desc="暂停后复制当前句，直接在浏览器里查翻译"
            icon={Languages}
            registerRef={registerSection}
          >
            <Row
              name="翻译网址"
              desc={`播放页点「翻译」时会先复制当前句，再用这个地址打开浏览器；{text} 会替换成句子，语言方向也写在这里。留空则不启用。`}
              grow
            >
              <input
                className="set-text-input"
                type="url"
                value={translateUrl}
                spellCheck={false}
                autoComplete="off"
                placeholder="https://www.deepl.com/translator#en/zh/{text}"
                aria-label="翻译网址模板"
                onChange={(event) =>
                  setPref("translate.url_template", event.currentTarget.value)
                }
              />
            </Row>

            <Row
              name="常用站点"
              desc={`选一个填进上面的框，再把语言方向改成你要的；网址上限 600 字符，拼出来太长时只开站点首页、句子留在剪贴板里。`}
            >
              <Select
                value=""
                options={TRANSLATE_PRESETS}
                ariaLabel="翻译站点预设"
                onChange={(value) => {
                  if (value) {
                    setPref("translate.url_template", value);
                  }
                }}
              />
              <Button
                disabled={!isUsableTemplate(translateUrl)}
                onClick={() => {
                  const target = buildTranslateUrl(
                    translateUrl,
                    "This is a sample sentence from EchoLoop.",
                  );
                  if (!target) {
                    toast.error("网址需要以 http:// 或 https:// 开头");
                    return;
                  }
                  void openInBrowser(target.url).catch(() =>
                    toast.error("没能打开浏览器，请检查默认浏览器设置"),
                  );
                }}
              >
                试一次
              </Button>
            </Row>
          </Panel>
          )}

          {/* ===== 外观 ===== */}
          {showPanel("appearance") && (
          <Panel
            id="appearance"
            title="外观"
            desc="主题与字幕字号 · 界面固定为简体中文"
            icon={Palette}
            registerRef={registerSection}
          >
            <Row
              name="主题"
              desc="跟随系统外观，或固定深色 / 浅色；手动选择后会记住，不再跟随系统。"
            >
              <Segmented
                options={THEME_OPTIONS}
                value={theme}
                ariaLabel="主题"
                onChange={(value) => setPref("appearance.theme", value)}
              />
            </Row>

            <Row
              name="字幕字号"
              desc="播放器画面下方当前句字幕的字号大小。"
            >
              <Segmented
                options={FONT_OPTIONS}
                value={fontSize}
                ariaLabel="字幕字号"
                onChange={(value) => setPref("subtitle.font_size", value)}
              />
            </Row>
          </Panel>
          )}

          {/* ===== 存储与隐私 ===== */}
          {showPanel("storage") && (
          <Panel
            id="storage"
            title="存储与隐私"
            desc="本机数据目录、缓存清理与隐私说明"
            icon={HardDrive}
            registerRef={registerSection}
          >
            <Row
              name="应用占用"
              desc="素材副本 + 缓存 + 数据库文件的合计；卸载应用会连同这个目录一起删除。"
            >
              <span className="set-value">{totalText}</span>
            </Row>

            <Row
              name="素材副本占用"
              desc="导入的素材与字幕副本，删除素材只影响应用副本，不影响你下载的原文件。"
            >
              <span className="set-value">{mediaText}</span>
            </Row>

            <Row
              name="缓存占用"
              desc="导入暂存、封面缩略图等临时文件，清空后不影响素材与字幕绑定。"
            >
              <span className="set-value">{cacheText}</span>
              <Button
                icon={<Trash2 size={14} />}
                disabled={busy === "cache" || (storage?.cacheBytes ?? 0) === 0}
                onClick={() => setConfirm("cache")}
              >
                清空缓存
              </Button>
            </Row>

            <Row
              name="清理已导入素材"
              desc={
                isAndroid()
                  ? `删除应用内全部素材与字幕副本（当前 ${mediaCount ?? 0} 个），素材库与播放记录一并清空；不会影响手机相册、下载目录里的原文件，需要时可重新导入。`
                  : `删除应用内全部素材与字幕副本（当前 ${mediaCount ?? 0} 个），素材库与播放记录一并清空；不会影响你下载的原文件，需要时可重新导入。`
              }
            >
              <Button
                variant="danger"
                icon={<Trash2 size={14} />}
                disabled={busy === "media" || !hasMedia}
                onClick={() => setConfirm("clearMedia")}
              >
                清理素材
              </Button>
            </Row>

            <Row
              name="数据目录"
              desc={
                isAndroid()
                  ? "数据存放在应用私有目录，其他应用无法读取；卸载应用会一并删除。"
                  : "素材库、字幕绑定、播放进度与偏好均保存在此目录。"
              }
            >
              <div className="path-chip" title={storage?.dataDir ?? ""}>
                <FolderOpen size={13} />
                <span className="path-text">{storage?.dataDir ?? "读取中…"}</span>
              </div>
              <Button
                icon={<Copy size={14} />}
                disabled={!storage}
                onClick={() => void copyDataDir()}
              >
                复制路径
              </Button>
              {!isAndroid() && (
                <Button
                  icon={<FolderOpen size={14} />}
                  disabled={!storage}
                  onClick={() => void fsApi.openDataDir().catch(() => {})}
                >
                  打开目录
                </Button>
              )}
            </Row>

            {!isAndroid() && (
              <Row
                name="切换数据目录"
                desc="可把数据放到空间更大的盘。切换后从空数据重新开始：素材、字幕绑定、播放进度与偏好全部清零，应用自动重启。"
              >
                <Button
                  icon={<FolderOpen size={14} />}
                  disabled={!storage || busy === "datadir"}
                  onClick={() => void pickDataDir()}
                >
                  更改目录
                </Button>
                {storage?.isCustomDir && (
                  <Button
                    icon={<RotateCcw size={14} />}
                    disabled={busy === "datadir"}
                    onClick={() => setPendingDataDir(storage.defaultDataDir)}
                  >
                    恢复默认
                  </Button>
                )}
              </Row>
            )}

            <div className="set-notice">
              <ShieldCheck size={15} />
              <span>
                EchoLoop 不联网、不上传任何文件与播放记录；素材库、字幕绑定与进度全部为本机数据。
                删除素材只影响应用副本，不影响你下载的原文件；素材库与字幕绑定、播放进度也不会随偏好重置而丢失。
              </span>
            </div>
          </Panel>
          )}

          {/* ===== 快捷键 ===== */}
          {showPanel("shortcuts") && (
          <Panel
            id="shortcuts"
            title="快捷键"
            desc="仅桌面端生效，移动端无键盘操作"
            icon={Keyboard}
            registerRef={registerSection}
          >
            <div className="keys-table">
              {SHORTCUTS.map((row) => (
                <div className="key-row" key={row.action}>
                  <span className="key-act">{row.action}</span>
                  <span className="key-bind">
                    {row.keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </Panel>
          )}

          {/* ===== 关于 ===== */}
          {showPanel("about") && (
          <Panel
            id="about"
            title="关于"
            desc="版本信息与偏好重置"
            icon={Info}
            registerRef={registerSection}
          >
            <div className="about-grid">
              <div className="about-card">
                <div className="k">应用版本</div>
                <div className="v">EchoLoop {APP_VERSION}</div>
              </div>
              <div className="about-card">
                <div className="k">编译时间</div>
                <div className="v">{formatBuildTime(__BUILD_TIME__)}</div>
              </div>
              <div className="about-card">
                <div className="k">技术基座</div>
                <div className="v">Tauri 2 · React 19 · TypeScript</div>
              </div>
              <div className="about-card">
                <div className="k">支持格式</div>
                <div className="v">
                  mp4 / mkv / webm · mp3 / m4a / aac / wav / flac / ogg
                </div>
              </div>
              <div className="about-card">
                <div className="k">字幕格式</div>
                <div className="v">srt · vtt · 带时间轴纯文本</div>
              </div>
            </div>
            <div className="about-actions">
              <Button
                variant="danger"
                icon={<RotateCcw size={14} />}
                disabled={busy === "reset"}
                onClick={() => setConfirm("reset")}
              >
                重置全部偏好
              </Button>
            </div>
          </Panel>
          )}
        </div>
      </div>

      {confirm === "cache" && (
        <ConfirmDialog
          open
          title="清空缓存？"
          description="缓存里是封面缩略图等临时文件，清空不会删除素材副本，也不会影响字幕绑定与播放进度。"
          confirmText="清空缓存"
          tone="danger"
          onCancel={() => setConfirm(null)}
          onConfirm={() => void clearCache()}
        />
      )}

      {confirm === "reset" && (
        <ConfirmDialog
          open
          title="重置全部偏好？"
          description="语速、循环、字幕、主题与分栏宽度都会回到默认值；素材库、字幕绑定、播放进度与窗口位置不受影响。"
          confirmText="重置偏好"
          tone="danger"
          onCancel={() => setConfirm(null)}
          onConfirm={() => void doResetPrefs()}
        />
      )}

      {confirm === "clearMedia" && (
        <ConfirmDialog
          open
          title="清理已导入素材？"
          description={`会删除应用内 ${mediaCount ?? 0} 个素材与字幕副本（约 ${mediaText}），素材库、字幕绑定与播放记录一并清空。${
            isAndroid()
              ? "手机相册、下载目录里的原文件不会被删除"
              : "你下载的原文件不会被删除"
          }，需要时可以重新导入。`}
          confirmText="继续"
          tone="danger"
          onCancel={() => setConfirm(null)}
          onConfirm={() => setConfirm("clearMediaFinal")}
        />
      )}

      {confirm === "clearMediaFinal" && (
        <ConfirmDialog
          open
          title="最后确认：清空素材库？"
          description="此操作不可撤销。清理后素材库为空，偏好设置与主题不受影响；原文件仍在原来的位置，重新导入即可恢复。"
          confirmText={busy === "media" ? "正在清理…" : "确认清理"}
          tone="danger"
          onCancel={() => {
            if (busy !== "media") {
              setConfirm(null);
            }
          }}
          onConfirm={() => void doClearMedia()}
        />
      )}

      {pendingDataDir && (
        <ConfirmDialog
          open
          title="切换数据目录？"
          description={`新目录：${pendingDataDir}。切换后会从空数据重新开始——素材库、字幕绑定、播放进度与偏好全部清零，应用随后自动重启。若目标目录里已有 EchoLoop 的旧数据（echoloop.db / media / cache），会先删除；当前目录里的文件不会被自动删除，需要时可手动清理。`}
          confirmText={busy === "datadir" ? "正在切换…" : "切换并重启"}
          tone="danger"
          onCancel={() => {
            if (busy !== "datadir") {
              setPendingDataDir(null);
            }
          }}
          onConfirm={() => void applyDataDir()}
        />
      )}
    </div>
  );
}