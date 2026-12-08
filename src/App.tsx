import { useEffect, useState } from "react";
import { navigate, useRoute, type Route } from "./app/router";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { ToastHost } from "./components/ToastHost";
import { DropOverlay } from "./components/DropOverlay";
import { ImportProgressDialog } from "./components/ImportProgressDialog";
import { DevComponentsPage } from "./pages/DevComponentsPage";
import { CollectionPage } from "./pages/CollectionPage";
import { LibraryPage } from "./pages/LibraryPage";
import { PlayerPage } from "./pages/PlayerPage";
import { SettingsPage } from "./pages/SettingsPage";
import { ensureImportEvents } from "./ui/importStore";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { exitApp, isAndroid, pushBackHandler, setOrientation } from "./lib/platform";
import "./styles/app.css";

function breadcrumbOf(route: Route): string[] {
  switch (route.page) {
    case "settings":
      return ["其他", "偏好设置"];
    case "dev":
      return ["开发", "组件预览"];
    case "player":
      return ["素材库", "播放"];
    case "collection":
      return ["库", "收藏夹"];
    case "library":
      return [
        "素材库",
        route.view === "recent"
          ? "最近播放"
          : route.view === "tag"
            ? `标签：${route.tag}`
            : "全部素材",
      ];
  }
}

function App() {
  const route = useRoute();
  const showDevPage = route.page === "dev" && import.meta.env.DEV;
  // Android 返回键：库页再按一次要弹「退出应用？」（M-10）
  const [exitConfirm, setExitConfirm] = useState(false);

  useEffect(() => {
    void ensureImportEvents();
  }, []);

  // Android：只有播放页允许旋转，素材库 / 设置 / 组件预览锁竖屏
  useEffect(() => {
    if (isAndroid()) {
      setOrientation(route.page === "player" ? "auto" : "portrait");
    }
  }, [route.page]);

  // 返回键逐层：退出确认 > 播放页→库 > 设置/预览→库 > 库页弹退出确认。
  // 页面内更细的一层（全屏等）由播放页自己 push，先于这里响应。
  useEffect(
    () =>
      pushBackHandler(() => {
        // 有确认框 / 输入框打开时，返回键等同于「取消」，不离开当前页。
        if (document.querySelector(".ui-dialog-overlay")) {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
          return true;
        }
        if (exitConfirm) {
          setExitConfirm(false);
          return true;
        }
        if (route.page === "player") {
          navigate({ page: "library", view: "all" });
          return true;
        }
        if (route.page === "settings" || route.page === "dev") {
          navigate({ page: "library", view: "all" });
          return true;
        }
        if (route.page === "collection") {
          navigate({ page: "library", view: "all" });
          return true;
        }
        setExitConfirm(true);
        return true;
      }),
    [route, exitConfirm],
  );

  return (
    <div className="app">
      <TitleBar
        breadcrumb={breadcrumbOf(route)}
        backTo={
          route.page === "player" ? { page: "library", view: "all" } : undefined
        }
      />

      <div className="main">
        {route.page !== "player" && <Sidebar route={route} />}

        <div className="content">
          {route.page === "library" && (
            <LibraryPage
              view={route.view}
              tag={route.view === "tag" ? route.tag : undefined}
            />
          )}
          {route.page === "player" && (
            <PlayerPage id={route.id} cue={route.cue} />
          )}
          {route.page === "collection" && <CollectionPage />}
          {route.page === "settings" && <SettingsPage />}
          {route.page === "dev" &&
            (showDevPage ? <DevComponentsPage /> : <LibraryPage view="all" />)}
        </div>
      </div>

      <ToastHost />
      <ImportProgressDialog />
      <DropOverlay />

      {exitConfirm && (
        <ConfirmDialog
          open
          title="退出应用？"
          description="退出后不会在后台继续播放；素材库、字幕绑定与播放进度都会保留，下次打开接着用。"
          confirmText="退出"
          cancelText="继续使用"
          tone="danger"
          onCancel={() => setExitConfirm(false)}
          onConfirm={() => {
            setExitConfirm(false);
            exitApp();
          }}
        />
      )}
    </div>
  );
}

export default App;