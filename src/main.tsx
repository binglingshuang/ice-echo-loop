import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initTheme } from "./ui/theme";
import "./styles/tokens.css";
import "./styles/controls.css";
import "./styles/app.css";

initTheme();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);