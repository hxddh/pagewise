/**
 * A labelled segmented control: one choice among a few, each a pill. Used by
 * the General page and the Models card.
 */
export function PillRow<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (id: T) => void;
}) {
  return (
    <div className="settings-pill-row">
      <span className="settings-pill-row-label">{label}</span>
      {hint && <span className="settings-row-hint">{hint}</span>}
      <div className="settings-pill-group" role="group" aria-label={label}>
        {options.map((opt) => (
          // raw-button: a segment of a segmented control; the group is the control, not each pill
          <button
            key={opt.id}
            type="button"
            className={`settings-pill ${value === opt.id ? "active" : ""}`}
            onClick={() => onChange(opt.id)}
            aria-pressed={value === opt.id}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
