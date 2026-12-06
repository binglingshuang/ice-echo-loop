import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { loadPrefs } from "./ui/prefsStore";
import { installNativeHooks } from "./lib/platform";
import "./styles/tokens.css";
import "./styles/controls.css";
import "./styles/app.css";

// 原生返回键 / 暂停通知的入口先挂上：原生随时可能 evaluateJavascript 过来。
installNativeHooks();

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

function render() {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

// 先读一次偏好再渲染：主题、语速等首屏即为用户上次的选择，不出现闪白或跳变。
// 读库是本地调用，正常在几十毫秒内完成；超过 1.5s 就按默认值先渲染，不阻塞启动。
Promise.race([
  loadPrefs(),
  new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
]).finally(render);