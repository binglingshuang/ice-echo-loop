import { useToastStore, type ToastKind } from "../ui/toast";

const COLORS: Record<ToastKind, string> = {
  error: "#e5484d",
  success: "#30a46c",
  info: "#3b82f6",
};

export function ToastHost() {
  const items = useToastStore((state) => state.items);
  const dismiss = useToastStore((state) => state.dismiss);

  if (items.length === 0) {
    return null;
  }

  return (
    <div
      style={{
        position: "fixed",
        left: "50%",
        bottom: 28,
        transform: "translateX(-50%)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        zIndex: 1000,
        pointerEvents: "none",
      }}
    >
      {items.map((item) => (
        <div
          key={item.id}
          role="status"
          onClick={() => dismiss(item.id)}
          style={{
            minWidth: 240,
            maxWidth: 460,
            padding: "10px 14px",
            borderRadius: 8,
            background: "#1e2128",
            border: "1px solid #2d313c",
            borderLeft: `3px solid ${COLORS[item.kind]}`,
            color: "#e6e8ef",
            fontSize: 13,
            lineHeight: 1.5,
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
            cursor: "pointer",
            pointerEvents: "auto",
          }}
        >
          {item.message}
        </div>
      ))}
    </div>
  );
}