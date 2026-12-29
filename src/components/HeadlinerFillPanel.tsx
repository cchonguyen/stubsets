import React, { useCallback, useEffect, useState } from 'react';
import { Button } from './ui/Button';
import { Equalizer } from './ui/Equalizer';
import { Notice } from './ui/Notice';
import { Pill } from './ui/Pill';
import { canonicalApi } from '../services/lineupApi';
import type { HeadlinerFillApplyItem, HeadlinerFillItem, HeadlinerFillPreview } from '../server/entities/headlinerFill';

const DISMISSED_STORAGE_KEY = 'stubsets.headlinerFill.dismissed';

export function readDismissedHeadliners(storage?: Pick<Storage, 'getItem'> | null): Set<string> {
  const s = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!s) return new Set();
  try {
    const raw = s.getItem(DISMISSED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === 'string' && v.length > 0));
  } catch {
    return new Set();
  }
}

export function writeDismissedHeadliners(ids: Set<string>, storage?: Pick<Storage, 'setItem'> | null): void {
  const s = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!s) return;
  try {
    s.setItem(DISMISSED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // ignore quota / private-mode storage failures
  }
}

export const HeadlinerFillPanel: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const [preview, setPreview] = useState<HeadlinerFillPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(() => readDismissedHeadliners());
  const [showDismissed, setShowDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await canonicalApi.headlinerFillPreview();
      const hidden = readDismissedHeadliners();
      setDismissed(hidden);
      setPreview(res);
      // Clean matches start pre-checked (excluding dismissed); ambiguous matches start unchecked.
      setSelected(new Set(res.clean.filter((i) => !hidden.has(i.editionId)).map((i) => i.editionId)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const cleanVisible = preview ? preview.clean.filter((i) => !dismissed.has(i.editionId)) : [];
  const confirmVisible = preview ? preview.confirm.filter((i) => !dismissed.has(i.editionId)) : [];
  const visibleItems: HeadlinerFillItem[] = [...cleanVisible, ...confirmVisible];
  const dismissedItems: HeadlinerFillItem[] = preview
    ? [...preview.clean, ...preview.confirm].filter((i) => dismissed.has(i.editionId))
    : [];

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const dismissItem = (id: string) => {
    setDismissed((prev) => {
      const next = new Set(prev);
      next.add(id);
      writeDismissedHeadliners(next);
      return next;
    });
    setSelected((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const restoreItem = (id: string) => {
    setDismissed((prev) => {
      const next = new Set(prev);
      next.delete(id);
      writeDismissedHeadliners(next);
      return next;
    });
  };

  const restoreAllDismissed = () => {
    const empty = new Set<string>();
    setDismissed(empty);
    writeDismissedHeadliners(empty);
    setShowDismissed(false);
  };

  const apply = async () => {
    if (!preview || !selected.size || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    let queue: HeadlinerFillApplyItem[] = visibleItems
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
              <div className="flex items-start gap-2.5">
                <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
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
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Dismiss ${item.editionName}`}
                  onClick={() => dismissItem(item.editionId)}
                >
                  Dismiss
                </Button>
              </div>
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
      {preview && visibleItems.length === 0 && (
        <Notice tone="success">
          All clean — no standalone concert editions need headliner links ({preview.scanned} scanned
          {dismissedItems.length > 0 ? `, ${dismissedItems.length} dismissed` : ''}).
        </Notice>
      )}
      {preview && visibleItems.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs tabular-nums text-text-muted">
              {selected.size} of {visibleItems.length} selected ({preview.scanned} scanned)
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  setSelected(
                    selected.size === visibleItems.length ? new Set() : new Set(visibleItems.map((i) => i.editionId)),
                  )
                }
              >
                {selected.size === visibleItems.length ? 'Clear all' : 'Select all'}
              </Button>
              <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void apply()}>
                {busy && <Equalizer size="sm" />} Apply {selected.size} approved
              </Button>
            </div>
          </div>
          {renderGroup('Clean matches (pre-checked)', cleanVisible, 'good')}
          {renderGroup('Needs confirmation (unchecked)', confirmVisible, 'warn')}
        </>
      )}
      {preview && dismissedItems.length > 0 && (
        <div className="space-y-2 border-t border-line pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setShowDismissed((v) => !v)}>
              {showDismissed ? 'Hide' : 'Show'} {dismissedItems.length} dismissed
            </Button>
            {showDismissed && (
              <Button variant="ghost" disabled={busy} onClick={restoreAllDismissed}>
                Restore all
              </Button>
            )}
          </div>
          {showDismissed && (
            <ul className="space-y-1.5">
              {dismissedItems.map((item) => (
                <li
                  key={item.editionId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface-1/50 px-3 py-2 text-xs text-text-muted"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-text">{item.editionName}</span>
                    <span className="ml-2 font-mono">{item.startDate ?? item.year}</span>
                    <span className="ml-2">→ {item.artistNames.join(', ')}</span>
                  </div>
                  <Button variant="ghost" disabled={busy} onClick={() => restoreItem(item.editionId)}>
                    Restore
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
