import { useState } from "react";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { Select } from "../ui/Select";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";
import { Tag } from "../ui/Tag";
import { Tooltip } from "../ui/Tooltip";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { toast } from "../ui/toast";
import { previewTheme, type ThemePreference } from "../ui/theme";

type SegmentValue = "all" | "video" | "audio";

export function DevComponentsPage() {
  const [theme, setTheme] = useState<ThemePreference>("system");
  const [switchOn, setSwitchOn] = useState(true);
  const [segment, setSegment] = useState<SegmentValue>("all");
  const [speed, setSpeed] = useState(30);
  const [encoding, setEncoding] = useState("auto");
  const [dialogOpen, setDialogOpen] = useState(false);

  function changeTheme(next: ThemePreference) {
    setTheme(next);
    previewTheme(next);
  }

  return (
    <div className="page preview">
      <div className="content-head">
        <div>
          <h1>组件预览</h1>
          <div className="sub">D-05 临时验收页 · 九类基础组件与深浅主题</div>
        </div>
      </div>

      <section className="preview-section">
        <h2>主题</h2>
        <div className="theme-switch">
          <Segmented
            ariaLabel="主题"
            value={theme}
            onChange={changeTheme}
            options={[
              { value: "dark", label: "深色" },
              { value: "light", label: "浅色" },
              { value: "system", label: "跟随系统" },
            ]}
          />
          <span className="preview-note">切换后整页（含标题栏、侧栏）即时换色。</span>
        </div>
      </section>

      <section className="preview-section">
        <h2>按钮</h2>
        <div className="preview-row">
          <Button variant="primary">导入素材</Button>
          <Button variant="secondary">加载字幕</Button>
          <Button variant="ghost">取消</Button>
          <Button variant="danger">移出素材库</Button>
          <Button variant="secondary" disabled>
            已禁用
          </Button>
          <Button variant="primary" size="sm">
            小尺寸
          </Button>
        </div>
      </section>

      <section className="preview-section">
        <h2>开关</h2>
        <div className="preview-row">
          <Switch checked={switchOn} onChange={setSwitchOn} label="记忆播放位置" />
          <Switch checked={false} onChange={() => {}} label="关闭态" />
          <Switch checked disabled onChange={() => {}} label="禁用" />
        </div>
      </section>

      <section className="preview-section">
        <h2>分段选择</h2>
        <div className="preview-row">
          <Segmented
            ariaLabel="素材筛选"
            value={segment}
            onChange={setSegment}
            options={[
              { value: "all", label: "全部" },
              { value: "video", label: "视频" },
              { value: "audio", label: "音频" },
            ]}
          />
          <Segmented
            ariaLabel="禁用示例"
            disabled
            value="all"
            onChange={() => {}}
            options={[
              { value: "all", label: "全部" },
              { value: "video", label: "视频" },
            ]}
          />
        </div>
      </section>

      <section className="preview-section">
        <h2>滑块</h2>
        <div className="preview-row">
          <Slider
            ariaLabel="循环间隔"
            value={speed}
            min={0}
            max={500}
            step={50}
            onChange={setSpeed}
            format={(value) => `${value}ms`}
          />
          <Slider
            ariaLabel="禁用滑块"
            value={40}
            disabled
            onChange={() => {}}
            format={(value) => `${value}%`}
          />
        </div>
      </section>

      <section className="preview-section">
        <h2>下拉</h2>
        <div className="preview-row">
          <Select
            ariaLabel="字幕编码"
            value={encoding}
            onChange={setEncoding}
            options={[
              { value: "auto", label: "编码：自动" },
              { value: "utf8", label: "编码：UTF-8" },
              { value: "gbk", label: "编码：GBK" },
            ]}
          />
          <Select
            ariaLabel="禁用下拉"
            value="auto"
            disabled
            onChange={() => {}}
            options={[{ value: "auto", label: "已禁用" }]}
          />
        </div>
      </section>

      <section className="preview-section">
        <h2>Toast</h2>
        <div className="preview-row">
          <Button onClick={() => toast.error("素材不存在")}>错误提示</Button>
          <Button onClick={() => toast.success("已保存")}>成功提示</Button>
          <Button onClick={() => toast.info("单句循环")}>普通提示</Button>
        </div>
      </section>

      <section className="preview-section">
        <h2>二次确认框</h2>
        <div className="preview-row">
          <Button variant="danger" onClick={() => setDialogOpen(true)}>
            打开确认框
          </Button>
          <span className="preview-note">Esc 与点击遮罩均可取消。</span>
        </div>
      </section>

      <section className="preview-section">
        <h2>标签</h2>
        <div className="preview-row">
          <Tag>默认</Tag>
          <Tag variant="ok">已配对</Tag>
          <Tag variant="warn">可能无法播放</Tag>
          <Tag variant="err">文件缺失</Tag>
          <Tag variant="accent">单句循环</Tag>
        </div>
      </section>

      <section className="preview-section">
        <h2>Tooltip</h2>
        <div className="preview-row">
          <Tooltip content="从本地导入音视频与字幕">
            <Button variant="secondary">悬停看提示</Button>
          </Tooltip>
          <Tooltip content="无字幕时不可用" placement="bottom">
            <Button variant="ghost" disabled>
              禁用按钮
            </Button>
          </Tooltip>
        </div>
      </section>

      <ConfirmDialog
        open={dialogOpen}
        title="从库中移除这个素材？"
        description="将删除应用目录内的副本与字幕绑定，释放约 128 MB 空间。不会影响你原来的下载文件。"
        confirmText="移出素材库"
        tone="danger"
        onCancel={() => setDialogOpen(false)}
        onConfirm={() => {
          setDialogOpen(false);
          toast.success("已移除（预览，不会真的删除）");
        }}
      />
    </div>
  );
}