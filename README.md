# EchoLoop

EchoLoop 是一款本地优先的**外语精听练习播放器**，基于 Tauri 2 + React 19 构建，仅支持 Windows 桌面端。

它的核心思路很简单：把「一段音视频 + 一份字幕」变成一个可以反复听的练习单元。听不懂就点那一句循环，太快就降到 0.75× 再听一遍，想从中间任何一句开始就直接点那一句。

所有素材只保存在本机——不联网、不串流、不上传任何文件与播放记录，安装后即可离线使用。

## 功能特性

**播放与字幕**

- 视频 `mp4 / mkv / webm`，音频 `mp3 / m4a / aac / wav / flac / ogg`，能否播放取决于系统解码能力
- 字幕支持 `srt`、`vtt` 与带时间轴的纯文本，编码自动识别 UTF-8 / GBK，支持整体偏移微调
- 字幕与播放进度实时联动，自动滚动高亮当前句；点击任意一句即跳转到该句开头
- 四种循环模式：不循环、整段循环、单句循环（可调 0–500ms 句间间隔）、AB 段循环
- 0.5×–2.0× 变速，**保持音高不变**；支持 0.05 步进微调，语速全局记忆
- 桌面端「翻译」按钮：复制当前句，再用设置里配好的网址模板（`{text}` 占位）在默认浏览器打开，语言方向写在网址里

**素材管理**

- 导入即复制：音视频与字幕复制进应用数据目录后，原始下载文件可随意移动或删除
- 同目录同主文件名的字幕自动配对（如 `lesson01.mp4` + `lesson01.srt`）
- 按「大小 + 内容哈希」判重，导入前预检磁盘空间，复制过程显示进度、可取消且不留残余
- 列表、搜索、按类型筛选、重命名、移除记录、副本移入回收站
- 副本缺失时降级为「文件缺失」状态，不会崩溃，提供「重新导入」入口

**界面布局**

- 宽屏：左画面 + 右字幕双栏，分隔条可拖动
- 窗口缩小时界面自动收窄，最小支持 960×640

**隐私与存储**

- 素材库、字幕绑定、播放进度、偏好全部存于本地 SQLite，零云端依赖
- 数据目录可切换到其他磁盘（切换即清空重来，不做迁移）
- 数据保存在本机，不提供账号与同步

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | React 19、TypeScript 6、Vite 8、Zustand、@tanstack/react-virtual、lucide-react |
| 桌面框架 | Tauri 2（`protocol-asset` 特性，作用域 `$APPDATA/media/**`） |
| 后端 | Rust（edition 2024 / toolchain 1.92.0）、rusqlite 0.43（bundled） |
| 媒体与文件 | encoding_rs + chardetng（字幕编码）、xxhash-rust（导入去重）、uuid、fs2、trash |

> Rust 侧锁定 `tauri-plugin-dialog 2.8.4` / `tauri-plugin-fs 2.7.1`，因为 2.9 / 2.8 要求 rustc 1.94。

## 目录结构

```
ice-echo-loop/
├── src/                     # 前端
│   ├── App.tsx              # 应用外壳与路由
│   ├── pages/               # LibraryPage / PlayerPage / SettingsPage
│   ├── components/          # 播放器控制、字幕面板、导入进度等
│   ├── api/                 # Tauri 命令封装（media / subtitle / fs / prefs / import）
│   ├── lib/                 # 循环、字幕解析与可播放性判断
│   ├── ui/                  # 通用控件与 Zustand store
│   └── styles/              # tokens.css / app.css / controls.css
├── src-tauri/
│   ├── src/
│   │   ├── commands.rs      # 素材、字幕、偏好、存储相关命令
│   │   ├── import.rs        # 导入流水线（复制、判重、空间预检）
│   │   ├── subtitle.rs      # 字幕解析与编码识别
│   │   ├── db.rs            # SQLite 结构与迁移
│   │   └── window_state.rs  # 窗口尺寸与位置记忆
│   ├── capabilities/        # 权限配置
│   └── tauri.conf.json      # 打包与应用配置
├── docs/                    # 软件说明书、技术栈、任务清单、开发进度、UI Mock
├── scripts/                 # 图标生成、10 万句字幕压测、窗口探针等辅助脚本
└── package.json
```

## 环境要求

- Node.js 20+ 与 **pnpm**（仓库使用 `pnpm-lock.yaml`）
- Rust 1.92.0（edition 2024），Windows 需 MSVC 工具链
- Windows：WebView2 Runtime（Windows 10/11 一般已内置）

仅支持 **Windows 10+** 桌面端；macOS 与 iOS 不在支持范围内，代码不引入 Apple 平台依赖。

## 快速开始

```bash
# 安装依赖
pnpm install

# 纯前端调试（浏览器打开 http://localhost:1420，Tauri 命令不可用）
pnpm dev

# 桌面端开发
pnpm tauri dev
```

## 构建与打包

```bash
# 生产前端资源
pnpm build

# Windows 安装包（NSIS，安装到当前用户）
pnpm tauri build
# 产物：src-tauri/target/release/bundle/nsis/EchoLoop_0.1.0_x64-setup.exe
```

发布构建已开启 `lto`、`opt-level = 3`、`strip` 与 `panic = "abort"`，产物体积较小。

## 数据存储

运行时数据位于应用数据目录（Windows 为 `%APPDATA%\com.bingl.echo-loop\`）：

```
echoloop.db     # 素材、字幕、句子、偏好
media/          # 导入的音视频与字幕副本
cache/          # 缩略图等临时文件
location.json   # 切换数据目录后留下的指针文件
```

`media/` 与 `cache/` 分离：清空缓存不影响素材，移除素材也不影响缓存可用。切换数据目录属于「清空重来」，旧目录文件不会被自动删除。

## 辅助脚本

| 脚本 | 用途 |
| --- | --- |
| `scripts/make-big-subtitle.py` | 生成 10 万句字幕，用于列表滚动性能验证 |
| `scripts/make-icon.ps1` | 从源图生成各尺寸应用图标 |
| `scripts/probe-window.ps1` | 探测窗口句柄与尺寸 |
| `scripts/set-window-state.py` | 写入窗口状态，复现记忆位置问题 |

## 文档

- [`docs/软件说明书.md`](docs/软件说明书.md) — 完整需求与交互规格
- [`docs/技术栈.md`](docs/技术栈.md) — 版本清单与选型说明
- [`docs/开发任务清单.md`](docs/开发任务清单.md) — 分阶段任务与验收条件
- [`docs/开发进度.md`](docs/开发进度.md) — 逐条实施记录与待人工确认项
- `docs/mock/` — 素材库、设置、播放页的高保真 UI 稿

## 边界与非目标

v0.1 明确不做：在线播放与链接导入、云同步与账号体系、字幕语音识别与机器翻译、视频转码与剪辑、macOS / iOS 版本、社交与打卡。后续版本候选见软件说明书第 8 章。