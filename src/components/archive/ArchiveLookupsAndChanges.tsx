import React, { useCallback, useEffect, useState } from 'react';
import { canonicalApi, CanonicalChangeRow, lineupApi, LookupJob, UndoConflictError } from '../../services/lineupApi';
import { LineupReview } from '../LineupReview';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Equalizer } from '../ui/Equalizer';
import { HintPill, type HintTone } from '../ui/HintPill';
import { Ledger } from '../ui/Ledger';
import { Notice } from '../ui/Notice';
import { VersionPicker } from '../ui/VersionPicker';
import { field, messageOf } from './types';

// Lookup queue status words.
const STATUS_WORDS: Record<LookupJob['status'], string> = {
  queued: 'Queued',
  running: 'Fetching',
  waiting_quota: 'Waiting for quota',
  needs_review: 'Ready to review',
  no_data: 'No lineup found',
  confirmed: 'Saved to the archive',
  failed: 'Failed',
  dismissed: 'Dismissed',
};
const STATUS_HINT: Record<LookupJob['status'], HintTone> = {
  queued: 'busy',
  running: 'busy',
  waiting_quota: 'needs',
  needs_review: 'needs',
  no_data: 'info',
  confirmed: 'done',
  failed: 'needs',
  dismissed: 'info',
};
const isActive = (j: LookupJob) => j.status === 'queued' || j.status === 'running' || j.status === 'waiting_quota';
const isDone = (j: LookupJob) => j.status === 'confirmed' || j.status === 'failed' || j.status === 'no_data';
// Retry runs the job again now (POST /api/lookups/:id/run).
const canRetry = (j: LookupJob) => j.status === 'waiting_quota' || j.status === 'no_data' || j.status === 'failed';
type LookupFilter = 'all' | 'review' | 'active' | 'done';

export const ArchiveLookups: React.FC<{ onEventsChanged?: () => void; artistNames?: string[] }> = ({ onEventsChanged, artistNames }) => {
  const [name, setName] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookups, setLookups] = useState<LookupJob[] | null>(null);
  const [filter, setFilter] = useState<LookupFilter>('all');
  const [reviewing, setReviewing] = useState<LookupJob | null>(null);
  const [openingReviewId, setOpeningReviewId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [clearingDone, setClearingDone] = useState(false);

  const loadLookups = useCallback(async () => {
    try {
      setLookups(await canonicalApi.lookups());
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    void loadLookups();
  }, [loadLookups]);

  // While any lookup is queued, running or waiting for quota, the list checks again every 20 seconds (paused while tab is hidden).
  const anyActive = (lookups ?? []).some(isActive);
  useEffect(() => {
    if (!anyActive) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadLookups();
    }, 20_000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) void loadLookups();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [anyActive, loadLookups]);

  const startLookup = async () => {
    setError(null);
    const y = Number(year);
    if (!name.trim()) return setError('Enter the event or festival name.');
    if (!Number.isInteger(y)) return setError('Enter a four-digit year.');
    setBusy(true);
    try {
      const started = await canonicalApi.ingest({ name: name.trim(), year: y, lineupUrl: url.trim() || undefined });
      // Show the new job at once, at the top of the list, without waiting for the next poll.
      setLookups((prev) => [started, ...(prev ?? []).filter((j) => j.id !== started.id)]);
      setName('');
      setUrl('');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const stop = async (id: string) => {
    setError(null);
    setRetrying(id);
    try {
      const latest = await lineupApi.stop(id);
      setLookups((prev) => (prev ?? []).map((j) => (j.id === id ? latest : j)));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setRetrying(null);
    }
  };

  const retry = async (id: string) => {
    setError(null);
    setRetrying(id);
    try {
      const latest = await lineupApi.retry(id);
      setLookups((prev) => (prev ?? []).map((j) => (j.id === id ? latest : j)));
      void loadLookups();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setRetrying(null);
    }
  };

  // List queries omit candidate JSONB to keep egress low; fetch the full job on Review click.
  const openReview = async (id: string) => {
    setError(null);
    setOpeningReviewId(id);
    try {
      setReviewing(await lineupApi.job(id));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setOpeningReviewId(null);
    }
  };

  const dismiss = async (id: string) => {
    setError(null);
    setRetrying(id);
    try {
      await lineupApi.dismiss(id);
      setLookups((prev) => (prev ?? []).filter((j) => j.id !== id));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setRetrying(null);
    }
  };

  const dismissDone = async (ids: string[]) => {
    if (!ids.length) return;
    setError(null);
    setClearingDone(true);
    try {
      const res = await canonicalApi.dismissDoneLookups(ids);
      const removed = new Set(res.ids);
      setLookups((prev) => (prev ?? []).filter((j) => !removed.has(j.id)));
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setClearingDone(false);
    }
  };

  if (reviewing) {
    return (
      <LineupReview
        job={reviewing}
        mode="canonical"
        artistNames={artistNames}
        onClose={() => setReviewing(null)}
        onSaved={() => {
          setReviewing(null);
          void loadLookups();
          onEventsChanged?.();
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
        <h3 className="font-display text-base font-normal text-text">Find a lineup for the catalog</h3>
        <p className="text-xs text-text-muted">Finds the lineup for an event you did not attend. Nothing is added to your log.</p>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Event or festival name" className={`${field} min-w-[12rem] flex-1`} placeholder="Event or festival name" value={name} onChange={(e) => setName(e.target.value)} />
          <input aria-label="Year" className={`${field} w-24 font-mono tabular-nums`} inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} />
          <input aria-label="Lineup URL (optional)" className={`${field} min-w-[12rem] flex-1`} placeholder="Lineup URL (optional)" value={url} onChange={(e) => setUrl(e.target.value)} />
          {name.trim() && /^\d{4}$/.test(year) && (
            <VersionPicker
              key={`${name.trim()}-${year}`}
              load={async () => canonicalApi.versions(name.trim(), Number(year))}
              onPick={(v) => setUrl(v.url)}
            />
          )}
          <Button variant="primary" onClick={startLookup} disabled={busy}>
            {busy && <Equalizer size="sm" />} Find lineup
          </Button>
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      </div>

      <section className="space-y-2" aria-labelledby="lookups-heading">
        {(() => {
          const all = lookups ?? [];
          const reviewJobs = all.filter((j) => j.status === 'needs_review');
          const activeJobs = all.filter(isActive);
          const doneJobs = all.filter(isDone);
          const shown =
            filter === 'review' ? reviewJobs : filter === 'active' ? activeJobs : filter === 'done' ? doneJobs : all;
          const tabs: Array<{ id: LookupFilter; label: string; count: number }> = [
            { id: 'all', label: 'All', count: all.length },
            { id: 'review', label: 'Ready to review', count: reviewJobs.length },
            { id: 'active', label: 'Active', count: activeJobs.length },
            { id: 'done', label: 'Done', count: doneJobs.length },
          ];
          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="lookups-heading" className="font-display text-base font-normal text-text">Lineup lookups</h3>
                {doneJobs.length > 0 && (
                  <Button variant="ghost" onClick={() => void dismissDone(doneJobs.map((j) => j.id))} disabled={clearingDone}>
                    {clearingDone && <Equalizer size="sm" />} Clear finished ({doneJobs.length})
                  </Button>
                )}
              </div>
              {all.length > 0 && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter lineup lookups">
                  {tabs.map((tab) => {
                    const active = filter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setFilter(tab.id)}
                        className={`min-h-11 rounded-full border px-2.5 py-0.5 text-xs sm:min-h-9 ${
                          active
                            ? 'border-transparent bg-accent-tint text-text'
                            : 'border-transparent bg-neutral-soft text-text-muted hover:text-text'
                        }`}
                      >
                        {tab.label}
                        <span className="ml-1.5 font-mono text-[11px] tabular-nums text-text-muted">{tab.count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              {lookups === null ? (
                <Equalizer />
              ) : all.length === 0 ? (
                <p className="text-sm text-text-muted">No lineup lookups yet. A new one shows here as soon as it starts.</p>
              ) : shown.length === 0 ? (
                <p className="text-sm text-text-muted">No lookups in this view.</p>
              ) : (
                <Ledger>
                  {shown.map((j) => (
                    <Ledger.Row key={j.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium text-text">{j.input.eventName}</span>
                      <span className="font-mono text-xs tabular-nums text-text-muted">{j.input.year}</span>
                      <HintPill tone={STATUS_HINT[j.status]}>{STATUS_WORDS[j.status]}</HintPill>
                      {j.status === 'failed' && j.lastError && <span className="basis-full text-xs text-bad">{j.lastError}</span>}
                      {j.status === 'waiting_quota' && j.waitingReason && <span className="basis-full text-xs text-warn">{j.waitingReason}</span>}
                      <span className="ml-auto flex gap-2">
                        {j.status === 'needs_review' && (
                          <Button variant="primary" onClick={() => void openReview(j.id)} disabled={openingReviewId === j.id}>
                            {openingReviewId === j.id && <Equalizer size="sm" />} Review
                          </Button>
                        )}
                        {(j.status === 'queued' || j.status === 'waiting_quota') && (
                          <Button variant="ghost" onClick={() => void stop(j.id)} disabled={retrying === j.id}>
                            Stop
                          </Button>
                        )}
                        {canRetry(j) && (
                          <Button onClick={() => void retry(j.id)} disabled={retrying === j.id}>
                            {retrying === j.id && <Equalizer size="sm" />} Retry
                          </Button>
                        )}
                        {isDone(j) && (
                          <Button variant="ghost" onClick={() => void dismiss(j.id)} disabled={retrying === j.id}>
                            Dismiss
                          </Button>
                        )}
                      </span>
                    </Ledger.Row>
                  ))}
                </Ledger>
              )}
            </>
          );
        })()}
      </section>
    </div>
  );
};

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// The Changes list (owner only): canonical changes, newest first, 50 a page through Load more.
// Undo is offered while a change is not undone. A refused Undo (409) leaves the row as it was and shows the server's message.
type ChangesList = { rows: CanonicalChangeRow[]; nextCursor: string | null; hasMore: boolean };

export const ArchiveChanges: React.FC = () => {
  const [list, setList] = useState<ChangesList | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Reloads the first page. Entries already loaded past it stay, in order, so a refresh never shrinks the list.
  const loadFirst = useCallback(async () => {
    const first = await canonicalApi.changes();
    setList((prev) => {
      const fresh: ChangesList = { rows: first.changes, nextCursor: first.nextCursor, hasMore: first.hasMore };
      if (!prev) return fresh;
      const shown = new Set(first.changes.map((r) => r.id));
      const beyond = prev.rows.filter((r) => !shown.has(r.id));
      return beyond.length === 0 ? fresh : { rows: [...first.changes, ...beyond], nextCursor: prev.nextCursor, hasMore: prev.hasMore };
    });
  }, []);

  useEffect(() => {
    loadFirst().catch((err) => setError(messageOf(err)));
  }, [loadFirst]);

  // Appends the next page from the cursor. A failure keeps every row already shown.
  const loadMore = async () => {
    const cursor = list?.nextCursor;
    if (!cursor) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await canonicalApi.changes(cursor);
      setList((prev) =>
        prev && {
          rows: [...prev.rows, ...page.changes.filter((r) => !prev.rows.some((x) => x.id === r.id))],
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
        },
      );
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const undo = async (row: CanonicalChangeRow) => {
    setBusyId(row.id);
    setError(null);
    setDone(null);
    try {
      const r = await canonicalApi.undoChange(row.id);
      const undoneAt = r.entry?.undoneAt ?? r.undoneAt ?? new Date().toISOString();
      setList((prev) => prev && { ...prev, rows: prev.rows.map((x) => (x.id === row.id ? { ...x, undoneAt } : x)) });
      setDone(`Undid: ${row.summary}.`);
      await loadFirst();
    } catch (err) {
      // A 409 (UndoConflictError) keeps this row unchanged. The message is the server's.
      setError(err instanceof UndoConflictError ? err.message : messageOf(err));
    } finally {
      setBusyId(null);
    }
  };

  const rows = list?.rows ?? [];
  return (
    <section className="space-y-3">
      <Callout id="archive-changes">
        Undo puts the records back as they were before a change. A change can only be undone after the later changes to the same records.
      </Callout>
      {done && <Notice tone="success">{done}</Notice>}
      {error && <Notice tone="warning">{error}</Notice>}
      {list === null ? (
        error ? null : <Equalizer />
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-muted">No changes yet.</p>
      ) : (
        <Ledger>
          {rows.map((r) => (
            <Ledger.Row key={r.id} className="space-y-1 text-sm">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className={r.undoneAt ? 'text-text-faint line-through' : 'text-text'}>{r.summary}</span>
                <span className="font-mono text-[11px] tabular-nums text-text-muted">{when(r.time)}</span>
                {r.undoneAt ? (
                  <span className="font-mono text-[11px] tabular-nums text-text-muted">Undone {when(r.undoneAt)}</span>
                ) : (
                  <span className="ml-auto">
                    <Button onClick={() => void undo(r)} disabled={busyId !== null}>
                      {busyId === r.id && <Equalizer size="sm" />} Undo
                    </Button>
                  </span>
                )}
              </div>
              <p className={`text-xs ${r.undoneAt ? 'text-text-faint line-through' : 'text-text-muted'}`}>
                {r.before} → {r.after}
              </p>
            </Ledger.Row>
          ))}
        </Ledger>
      )}
      {list?.hasMore && (
        <div>
          <Button onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore && <Equalizer size="sm" />} Load more
          </Button>
        </div>
      )}
    </section>
  );
};
