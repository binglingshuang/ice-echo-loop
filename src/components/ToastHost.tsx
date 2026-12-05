import { useToastStore } from "../ui/toast";

export function ToastHost() {
  const items = useToastStore((state) => state.items);
  const dismiss = useToastStore((state) => state.dismiss);

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="ui-toast-host">
      {items.map((item) => (
        <div
          key={item.id}
          role="status"
          className={`ui-toast ui-toast--${item.kind}`}
          onClick={() => dismiss(item.id)}
        >
          {item.message}
        </div>
      ))}
    </div>
  );
}