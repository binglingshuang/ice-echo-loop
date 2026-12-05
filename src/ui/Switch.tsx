interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  ariaLabel?: string;
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  ariaLabel,
}: SwitchProps) {
  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel ?? label}
      disabled={disabled}
      className={`ui-switch${checked ? " on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="ui-switch-knob" />
    </button>
  );

  if (!label) {
    return control;
  }

  return (
    <label className={`ui-switch-row${disabled ? " is-disabled" : ""}`}>
      {control}
      <span>{label}</span>
    </label>
  );
}