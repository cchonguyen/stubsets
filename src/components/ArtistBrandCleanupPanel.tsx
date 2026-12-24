import React, { useCallback, useEffect, useState } from 'react';
import { Button } from './ui/Button';
import { Equalizer } from './ui/Equalizer';
import { Notice } from './ui/Notice';
import { Pill } from './ui/Pill';
import type { ArtistBrandCleanupGroup } from '../server/entities/artistBrandCleanup';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
  return body as T;
}

export const ArtistBrandCleanupPanel: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const [groups, setGroups] = useState<ArtistBrandCleanupGroup[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetchJson<{ groups: ArtistBrandCleanupGroup[] }>('/api/manage/canonical/artist-brand-cleanup');
      setGroups(res.groups);
      setSelected(new Set(res.groups.map((g) => g.brandId)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const apply = async () => {
    if (!selected.size || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    let queue = [...selected];
    let totalSeries = 0;
    let totalBrands = 0;
    try {
      while (queue.length > 0) {
        const res = await fetchJson<{ seriesUpdated: number; brandsRemoved: number; remainingBrandIds: string[] }>(
          '/api/manage/canonical/artist-brand-cleanup',
          { method: 'POST', body: JSON.stringify({ brandIds: queue }) },
        );
        totalSeries += res.seriesUpdated;
        totalBrands += res.brandsRemoved;
        if (res.remainingBrandIds.length === queue.length) break;
        queue = res.remainingBrandIds;
      }
      setNotice(
        `Updated ${totalSeries} tour ${totalSeries === 1 ? 'series' : 'series'} and removed ${totalBrands} empty artist ${totalBrands === 1 ? 'brand' : 'brands'}.`,
      );
      await load();
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-text-muted">
        Moves tour series off artist-named brands onto canonical headlining artists, and removes brand rows only when no non-tour series or organizers remain. Every series update is logged and undoable in Activity.
      </p>
      {error && <Notice tone="warning">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      {groups === null && !error && (
        <p className="flex items-center gap-2 text-sm text-text-muted">
          <Equalizer /> <span>Scanning artist-named brands…</span>
        </p>
      )}
      {groups && groups.length === 0 && (
        <Notice tone="success">All clean — no artist-named brands need cleanup.</Notice>
      )}
      {groups && groups.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-xs tabular-nums text-text-muted">
              {selected.size} of {groups.length} selected
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  setSelected(selected.size === groups.length ? new Set() : new Set(groups.map((g) => g.brandId)))
                }
              >
                {selected.size === groups.length ? 'Clear all' : 'Select all'}
              </Button>
              <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void apply()}>
                {busy && <Equalizer size="sm" />} Apply {selected.size} approved
              </Button>
            </div>
          </div>
          <ul className="space-y-2">
            {groups.map((g) => (
              <li key={g.brandId} className="rounded-card border border-line bg-surface-1 p-3 text-sm">
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={selected.has(g.brandId)}
                    onChange={() => toggle(g.brandId)}
                    disabled={busy}
                    className="mt-1 h-4 w-4 accent-accent"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-text">{g.brandName}</span>
                      <Pill tone={g.removeBrand ? 'warn' : 'neutral'}>
                        {g.removeBrand ? 'Remove brand' : `Keep brand (${g.keptReason})`}
                      </Pill>
                    </div>
                    {g.seriesMoves.length === 0 ? (
                      <p className="text-xs text-text-muted">Empty artist brand (0 series).</p>
                    ) : (
                      <ul className="space-y-0.5 text-xs text-text-muted">
                        {g.seriesMoves.map((m) => (
                          <li key={m.slug}>
                            <span className="text-text">{m.fromName}</span> →{' '}
                            <span className="font-medium text-text">{m.toName}</span>{' '}
                            <span className="text-text-faint">(artist: {g.artistName})</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
};
