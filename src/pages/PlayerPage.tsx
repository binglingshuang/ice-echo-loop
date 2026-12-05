interface PlayerPageProps {
  id: string;
}

export function PlayerPage({ id }: PlayerPageProps) {
  return (
    <div className="player-page">
      <div className="player-card">
        <div className="stage-placeholder">
          <span>播放页占位</span>
          <small>素材：{id}</small>
        </div>
        <p className="page-hint">播放内核将在 D-15 接入，此处仅验证页面路由。</p>
      </div>
    </div>
  );
}