import React, { useCallback, useEffect, useState } from 'react';
import { Button } from './ui/Button';
import { Equalizer } from './ui/Equalizer';
import { Notice } from './ui/Notice';
import { Pill } from './ui/Pill';
import { canonicalApi } from '../services/lineupApi';
import type { HeadlinerFillApplyItem, HeadlinerFillItem, HeadlinerFillPreview } from '../server/entities/headlinerFill';

export const HeadlinerFillPanel: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const [preview, setPreview] = useState<HeadlinerFillPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await canonicalApi.headlinerFillPreview();
      setPreview(res);
      // Clean matches start pre-checked; ambiguous "needs confirmation" matches start unchecked.
      setSelected(new Set(res.clean.map((i) => i.editionId)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const allItems: HeadlinerFillItem[] = preview ? [...preview.clean, ...preview.confirm] : [];

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const apply = async () => {
    if (!preview || !selected.size || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    let queue: HeadlinerFillApplyItem[] = allItems
      .filter((i) => selected.has(i.editionId))
      .map((i) => ({ editionId: i.editionId, artistKeys: i.artistKeys }));
    let totalApplied = 0;
    let totalSkipped = 0;
    try {
      while (queue.length > 0) {
        const res = await canonicalApi.headlinerFillApply(queue);
        totalApplied += res.applied;
        totalSkipped += res.skipped;
        if (res.left === 0 || res.remaining.length >= queue.length) break;
        queue = res.remaining;
      }
      setNotice(
        `Linked headlining artists on ${totalApplied} standalone ${totalApplied === 1 ? 'edition' : 'editions'}${totalSkipped ? ` (${totalSkipped} skipped)` : ''}. Every write is logged and undoable in edition history.`,
      );
      await load();
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const renderGroup = (title: string, items: HeadlinerFillItem[], tone: 'good' | 'warn') => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h4>
          <Pill tone={tone}>{items.length}</Pill>
        </div>
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.editionId} className="rounded-card border border-line bg-surface-1 p-3 text-sm">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={selected.has(item.editionId)}
                  onChange={() => toggle(item.editionId)}
                  disabled={busy}
                  className="mt-1 h-4 w-4 accent-accent"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-text">{item.editionName}</span>
                    <span className="font-mono text-xs text-text-muted">{item.startDate ?? item.year}</span>
                    {item.venue && <span className="text-xs text-text-faint">· {item.venue}</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-text-muted">Headliner:</span>
                    {item.artistNames.map((name) => (
                      <Pill key={name} tone="highlight">{name}</Pill>
                    ))}
                  </div>
                  <p className="text-xs text-text-muted">{item.reason}</p>
                </div>
              </label>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-text-muted">
        Fills structural headlining artists (<code className="font-mono text-xs">artist_keys</code>) on standalone concert editions (excluding festivals, brand events, and artist tours). Every write uses <code className="font-mono text-xs">headerOnly</code> and is undoable in edition history.
      </p>
      {error && <Notice tone="warning">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      {preview === null && !error && (
        <p className="flex items-center gap-2 text-sm text-text-muted">
          <Equalizer /> <span>Scanning standalone concert editions…</span>
        </p>
      )}
      {preview && allItems.length === 0 && (
        <Notice tone="success">All clean — no standalone concert editions need headliner links ({preview.scanned} scanned).</Notice>
      )}
      {preview && allItems.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs tabular-nums text-text-muted">
              {selected.size} of {allItems.length} selected ({preview.scanned} scanned)
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  setSelected(selected.size === allItems.length ? new Set() : new Set(allItems.map((i) => i.editionId)))
                }
              >
                {selected.size === allItems.length ? 'Clear all' : 'Select all'}
              </Button>
              <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void apply()}>
                {busy && <Equalizer size="sm" />} Apply {selected.size} approved
              </Button>
            </div>
          </div>
          {renderGroup('Clean matches (pre-checked)', preview.clean, 'good')}
          {renderGroup('Needs confirmation (unchecked)', preview.confirm, 'warn')}
        </>
      )}
    </div>
  );
};
