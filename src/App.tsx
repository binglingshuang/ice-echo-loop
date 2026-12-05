import { useRoute, type Route } from "./app/router";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { ToastHost } from "./components/ToastHost";
import { LibraryPage } from "./pages/LibraryPage";
import { PlayerPage } from "./pages/PlayerPage";
import { SettingsPage } from "./pages/SettingsPage";
import "./styles/app.css";

function breadcrumbOf(route: Route): string[] {
  switch (route.page) {
    case "settings":
      return ["其他", "偏好设置"];
    case "player":
      return ["素材库", "播放"];
    case "library":
      return [
        "素材库",
        route.view === "recent"
          ? "最近播放"
          : route.view === "unmatched"
            ? "待配字幕"
            : "全部素材",
      ];
  }
}

function App() {
  const route = useRoute();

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
          {route.page === "library" && <LibraryPage view={route.view} />}
          {route.page === "player" && <PlayerPage id={route.id} />}
          {route.page === "settings" && <SettingsPage />}
        </div>
      </div>

      <ToastHost />
    </div>
  );
}

export default App;