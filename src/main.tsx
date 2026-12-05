import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { loadPrefs } from "./ui/prefsStore";
import "./styles/tokens.css";
import "./styles/controls.css";
import "./styles/app.css";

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