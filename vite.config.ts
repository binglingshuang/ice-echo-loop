import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";

const host = process.env.TAURI_DEV_HOST;

// 版本号优先取 Tauri 配置（安装包/APK 实际使用的版本），回退 package.json
function readVersion(): string {
  const read = (path: string) => {
    try {
      return JSON.parse(
        readFileSync(new URL(path, import.meta.url), "utf-8"),
      ) as { version?: string };
    } catch {
      return undefined;
    }
  };
  return (
    read("./src-tauri/tauri.conf.json")?.version ??
    read("./package.json")?.version ??
    "0.0.0"
  );
}
const APP_VERSION = readVersion();

// 编译时间：配置加载时（dev 启动 / 正式构建）取一次，随产物固化
const BUILD_TIME = new Date().toISOString();

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __BUILD_TIME__: JSON.stringify(BUILD_TIME),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
