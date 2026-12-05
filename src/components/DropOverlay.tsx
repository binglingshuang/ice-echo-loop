import { useEffect, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { FolderDown } from "lucide-react";
import { useImportStore } from "../ui/importStore";
import { toast } from "../ui/toast";

/**
 * 桌面端拖拽导入：文件或文件夹拖到窗口任意位置时显示遮罩，
 * 松手后交给导入服务走同一套复制流程。
 */
export function DropOverlay() {
  const [active, setActive] = useState(false);
  const [count, setCount] = useState(0);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    let disposed = false;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;

        if (payload.type === "enter") {
          setCount(payload.paths.length);
          setActive(true);
          return;
        }

        if (payload.type === "over") {
          setActive(true);
          return;
        }

        if (payload.type === "leave") {
          setActive(false);
          setCount(0);
          return;
        }

        setActive(false);
        setCount(0);

        const paths = payload.paths;
        if (paths.length === 0) {
          return;
        }

        const store = useImportStore.getState();
        if (store.status === "running") {
          toast.info("正在导入，请等当前任务结束后再拖入");
          return;
        }
        void store.start(paths);
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          dispose = unlisten;
        }
      })
      .catch(() => {
        // 浏览器预览（无 Tauri 运行时）时忽略，不影响页面。
      });

    return () => {
      disposed = true;
      dispose?.();
    };
  }, []);

  if (!active) {
    return null;
  }

  return (
    <div className="drop-overlay" aria-hidden="true">
      <div className="drop-card">
        <FolderDown size={30} />
        <strong>松开以导入</strong>
        <span>
          {count > 0 ? `共 ${count} 项，` : ""}
          文件与文件夹都会复制到应用目录
        </span>
      </div>
    </div>
  );
}