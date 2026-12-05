import { useEffect, useState } from "react";
import { fsApi, mediaApi, type AppPaths } from "./api";
import { ToastHost } from "./components/ToastHost";

const isDev = import.meta.env.DEV;

function App() {
  const [paths, setPaths] = useState<AppPaths | null>(null);

  useEffect(() => {
    fsApi.appPaths().then(setPaths).catch(() => {
      // 失败提示已由 api 层 toast 展示，这里只避免未捕获异常。
    });
  }, []);

  async function triggerMissingMedia() {
    try {
      await mediaApi.get("__dev_missing_media__");
    } catch {
      // 预期失败：toast 已提示「素材不存在」。
    }
  }

  return (
    <main
      style={{
        display: "grid",
        placeItems: "center",
        minHeight: "100vh",
        background: "#12141a",
        color: "#e6e8ef",
        fontFamily:
          '"Segoe UI", "Microsoft YaHei", system-ui, -apple-system, sans-serif',
      }}
    >
      <div style={{ textAlign: "center" }}>
        <h1 style={{ margin: 0, fontSize: 28, letterSpacing: 1 }}>EchoLoop</h1>
        <p style={{ marginTop: 8, color: "#8b90a0" }}>桌面端工程骨架已就绪</p>

        {isDev && (
          <div
            style={{
              marginTop: 32,
              padding: 16,
              border: "1px dashed #333846",
              borderRadius: 10,
              textAlign: "left",
              fontSize: 12,
              color: "#9aa0b0",
              maxWidth: 560,
            }}
          >
            <div style={{ marginBottom: 8, color: "#c8ccda" }}>开发自检（D-03）</div>
            <button
              type="button"
              onClick={triggerMissingMedia}
              style={{
                padding: "6px 12px",
                borderRadius: 6,
                border: "1px solid #3a4050",
                background: "#1e2128",
                color: "#e6e8ef",
                cursor: "pointer",
              }}
            >
              查询不存在的素材
            </button>
            <div style={{ marginTop: 10, wordBreak: "break-all" }}>
              数据目录：{paths ? paths.dataDir : "读取中…"}
            </div>
          </div>
        )}
      </div>
      <ToastHost />
    </main>
  );
}

export default App;