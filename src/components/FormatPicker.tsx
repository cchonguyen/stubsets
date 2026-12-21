import React, { useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';
import { FORMAT_GROUPS, FORMATS, HOUSE_RULES } from '../shared/formats';

// Pick one shared Format from the fixed list and any house rules (docs/specs/format-and-badges.md).
// The list is searchable; tapping the picked Format again clears it (the server decides who may clear).
export const FormatPicker: React.FC<{
  format?: string;
  houseRules: string[];
  busy?: boolean;
  onFormat: (key: string | null) => void;
  onHouseRules: (keys: string[]) => void;
}> = ({ format, houseRules, busy, onFormat, onHouseRules }) => {
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? FORMATS.filter((f) => f.label.toLowerCase().includes(t)) : FORMATS;
  }, [q]);
  const chip = (on: boolean) =>
    `inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-sm transition-colors disabled:opacity-50 ${
      on ? 'bg-accent-fill text-on-accent' : 'bg-surface-3 text-text hover:bg-neutral-soft'
    }`;
  return (
    <div className="space-y-2 rounded-card border border-line bg-surface-2 p-2">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search Formats"
        aria-label="Search Formats"
        className="w-full rounded-control border border-line bg-surface px-2 py-1 text-sm text-text placeholder:text-text-muted"
      />
      <div className="space-y-2" role="radiogroup" aria-label="Format">
        {FORMAT_GROUPS.map((g) => {
          const items = shown.filter((f) => f.group === g.key);
          if (!items.length) return null;
          return (
            <div key={g.key} className="space-y-1">
              <div className="text-xs text-text-muted">{g.label}</div>
              <div className="flex flex-wrap gap-1.5">
                {items.map((f) => (
                  <button
                    key={f.key}
                    role="radio"
                    aria-checked={format === f.key}
                    disabled={busy}
                    onClick={() => onFormat(format === f.key ? null : f.key)}
                    className={chip(format === f.key)}
                  >
                    {format === f.key && <Check className="h-3 w-3" />}
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        {shown.length === 0 && <span className="text-sm text-text-muted">No Format matches.</span>}
      </div>
      <div>
        <div className="mb-1 text-xs text-text-muted">House rules</div>
        <div className="flex flex-wrap gap-1.5">
          {HOUSE_RULES.map((r) => {
            const on = houseRules.includes(r.key);
            return (
              <button
                key={r.key}
                aria-pressed={on}
                disabled={busy}
                onClick={() => onHouseRules(on ? houseRules.filter((k) => k !== r.key) : [...houseRules, r.key])}
                className={chip(on)}
              >
                {on && <X className="h-3 w-3" />}
                {r.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
