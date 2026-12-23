import type { ReactNode } from "react";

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
  note,
}: {
  label: string;
  hint?: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (id: T) => void;
  /** A line under the pills about what the choice fills (47.0: the read-pages cache). */
  note?: ReactNode;
}) {
  return (
    <div className="settings-row">
      <div>
        <span className="settings-row-title">{label}</span>
        {hint && <span className="settings-row-hint">{hint}</span>}
        {note}
      </div>
      <div className="segmented" role="group" aria-label={label}>
        {options.map((opt) => (
          // raw-button: a segment of a segmented control; the group is the control, not each pill
          <button
            key={opt.id}
            type="button"
            className={`segment ${value === opt.id ? "active" : ""}`}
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
