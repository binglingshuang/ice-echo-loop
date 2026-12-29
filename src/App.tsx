import { useEffect } from "react";
import { useRoute, type Route } from "./app/router";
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

  useEffect(() => {
    void ensureImportEvents();
  }, []);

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
    </div>
  );
}

export default App;