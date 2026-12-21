import React, { useState } from 'react';
import { Tag } from 'lucide-react';
import { eventsApi } from '../services/lineupApi';
import type { LoggedEvent } from '../server/events/types';
import { FORMAT_GROUPS, FORMATS } from '../shared/formats';

// "Set Format" for the shown rows (docs/specs/format-and-badges.md). One request per event, so each stays
// inside the Worker's budget. Events with no edition are skipped; a member's change to a set Format is sent to the owner.
export const BulkFormat: React.FC<{ rows: LoggedEvent[]; onDone: () => void }> = ({ rows, onDone }) => {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const linked = rows.filter((e) => e.editionId);
  const apply = async () => {
    if (!format) return;
    setBusy(true);
    setNote(null);
    let set = 0;
    let proposed = 0;
    let failed = 0;
    for (const e of linked) {
      if (e.editionFormat === format) continue;
      try {
        const r = await eventsApi.setFormat(e.id, { format });
        if (r.proposed) proposed++;
        else set++;
      } catch {
        failed++;
      }
    }
    const skipped = rows.length - linked.length;
    setNote(
      [`Set ${set}.`, proposed ? `${proposed} sent to the owner.` : '', skipped ? `${skipped} not linked to an edition.` : '', failed ? `${failed} failed.` : '']
        .filter(Boolean)
        .join(' '),
    );
    setBusy(false);
    onDone();
  };
  return (
    <span className="relative inline-block">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-control px-2 py-1 text-xs text-accent hover:underline"
      >
        <Tag className="h-3.5 w-3.5" aria-hidden="true" /> Set Format for these {rows.length}
      </button>
      {open && (
      <div className="absolute left-0 z-20 mt-1 w-72 space-y-2 rounded-card border border-line bg-surface-2 p-3 shadow-xl shadow-black/30">
        <label className="block text-xs text-text-muted" htmlFor="bulk-format">
          Format for {linked.length} linked {linked.length === 1 ? 'show' : 'shows'}
        </label>
        <select
          id="bulk-format"
          value={format}
          onChange={(e) => setFormat(e.target.value)}
          className="min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-2 text-sm text-text"
        >
          <option value="">Pick a Format</option>
          {FORMAT_GROUPS.map((g) => (
            <optgroup key={g.key} label={g.label}>
              {FORMATS.filter((f) => f.group === g.key).map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button
          type="button"
          disabled={!format || busy || !linked.length}
          onClick={() => void apply()}
          className="min-h-9 w-full rounded-control bg-accent-tint px-2.5 py-1 text-sm text-text hover:bg-row-hover disabled:opacity-50"
        >
          {busy ? 'Setting…' : 'Set Format'}
        </button>
        {note && (
          <p role="status" className="text-xs text-text-muted">
            {note}
          </p>
        )}
      </div>
      )}
    </span>
  );
};
