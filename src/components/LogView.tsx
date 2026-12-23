import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Search } from 'lucide-react';
import { eventsApi } from '../services/lineupApi';
import { describeEntry, type ActivityAction, type ActivityEntry } from '../server/events/activityLog';
import type { LoggedEvent } from '../server/events/types';
import { Button } from './ui/Button';
import { Ledger } from './ui/Ledger';
import { MenuButton } from './ui/MenuButton';
import { Notice } from './ui/Notice';
import { Confirm } from './ui/Confirm';
import { useVault } from './VaultContext';

const PAGE_SIZE = 25;

type ActionFilter = 'all' | ActivityAction;

const ACTION_OPTIONS: Array<{ value: ActionFilter; label: string }> = [
  { value: 'all', label: 'All actions' },
  { value: 'update', label: 'Edits' },
  { value: 'create', label: 'Added' },
  { value: 'delete', label: 'Deleted' },
  { value: 'restore', label: 'Restored' },
  { value: 'undo', label: 'Undos' },
];

const SORT_OPTIONS: Array<{ value: 'desc' | 'asc'; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { value: 'desc', label: 'Newest first', icon: ArrowDownWideNarrow },
  { value: 'asc', label: 'Oldest first', icon: ArrowUpNarrowWide },
];

function dateGroupKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dateGroupLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function timeOnly(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { timeStyle: 'short' });
}

// The Log: shows in Recently deleted (Restore brings one back) and every change you have made.
// Undo writes a field back; a notes or companions change is undone only with the vault unlocked.
export function LogView({
  eventId,
  onShowAll,
  compact = false,
  onOpenFull,
}: {
  eventId?: string | null;
  onShowAll?: () => void;
  compact?: boolean;
  onOpenFull?: () => void;
}) {
  const vault = useVault();
  const locked = vault.status !== 'unlocked';
  const [trash, setTrash] = useState<LoggedEvent[] | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // What the confirm dialog is asking about: one show's id, or 'all' for the whole trash.
  const [erasing, setErasing] = useState<string | 'all' | null>(null);

  // Filter & sort controls (server-side).
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [action, setAction] = useState<ActionFilter>('all');
  const [sort, setSort] = useState<'desc' | 'asc'>('desc');

  useEffect(() => {
    const t = window.setTimeout(() => setQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadNamesAndTrash = useCallback(async () => {
    const [active, deleted] = await Promise.all([
      eventsApi.list(),
      compact ? Promise.resolve([] as LoggedEvent[]) : eventsApi.deleted(),
    ]);
    setTrash(deleted);
    setNames(Object.fromEntries([...active.events, ...deleted].map((e) => [e.id, e.name])));
  }, [compact]);

  const loadActivityPage = useCallback(
    async (offset: number, append: boolean) => {
      const limit = compact ? 20 : PAGE_SIZE;
      const page = await eventsApi.activityPage({
        limit,
        offset,
        action: compact ? undefined : action,
        eventId: eventId ?? undefined,
        sort: compact ? 'desc' : sort,
        q: compact ? undefined : query,
      });
      setActivity((prev) => (append && prev ? [...prev, ...page.activity] : page.activity));
      setTotal(page.total);
      setHasMore(page.hasMore);
    },
    [compact, action, eventId, sort, query],
  );

  const loadAll = useCallback(async () => {
    try {
      await Promise.all([loadNamesAndTrash(), loadActivityPage(0, false)]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the Log.');
    }
  }, [loadNamesAndTrash, loadActivityPage]);

  useEffect(() => {
    void loadNamesAndTrash().catch((err) => {
      setError(err instanceof Error ? err.message : 'Could not load the Log.');
    });
  }, [loadNamesAndTrash]);

  useEffect(() => {
    void loadActivityPage(0, false)
      .then(() => setError(null))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load changes.'));
  }, [loadActivityPage]);

  const loadMore = async () => {
    if (!activity || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      await loadActivityPage(activity.length, true);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load more changes.');
    } finally {
      setLoadingMore(false);
    }
  };

  const restore = async (id: string) => {
    setBusy(id);
    try {
      await eventsApi.restore(id);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore that show.');
    } finally {
      setBusy(null);
    }
  };

  const erase = async (target: string | 'all') => {
    setErasing(null);
    setBusy(target);
    try {
      if (target === 'all') await eventsApi.emptyTrash();
      else await eventsApi.erase(target);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete that show.');
    } finally {
      setBusy(null);
    }
  };

  // Says why a change could not be undone, in words, instead of showing the code the server sent.
  const undoReason = (err: unknown) => {
    const text = err instanceof Error ? err.message : '';
    if (text.includes('value-changed')) return 'Not undone: that field was changed again after this.';
    if (text.includes('vault-locked')) return 'Unlock vault to undo.';
    if (text.includes('not-undoable')) return 'This change cannot be undone: its text was not stored.';
    if (text.includes('person-gone')) return 'Not undone: someone you went with is no longer in your people.';
    if (text.includes('gone')) return 'Not undone: that show is no longer there.';
    return 'Could not undo that change.';
  };

  const undo = async (a: ActivityEntry) => {
    setBusy(a.id);
    try {
      await eventsApi.undo(a.id, locked);
      await loadAll();
    } catch (err) {
      setError(undoReason(err));
    } finally {
      setBusy(null);
    }
  };

  const nameOf = (id: string | null) => (id && names[id]) || 'a show';
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  const groupedActivity = useMemo(() => {
    const list = activity ?? [];
    const groups: Array<{ key: string; label: string; items: ActivityEntry[] }> = [];
    for (const item of list) {
      const key = dateGroupKey(item.at);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.items.push(item);
      else groups.push({ key, label: dateGroupLabel(item.at), items: [item] });
    }
    return groups;
  }, [activity]);

  return (
    <div className={compact ? 'space-y-4' : 'space-y-8'}>
      {error && <Notice tone="warning">{error}</Notice>}

      {!compact && eventId && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface-1 px-4 py-2.5 text-sm text-text-muted">
          <span>
            Showing the history of <span className="font-semibold text-text">{nameOf(eventId)}</span>
          </span>
          {onShowAll && (
            <Button variant="ghost" onClick={onShowAll}>
              Show all
            </Button>
          )}
        </div>
      )}

      {!compact && (
        <section className="space-y-3">
          <div>
            <h2 className="poster-head text-2xl text-text">Recently deleted</h2>
            <p className="text-xs text-text-muted">Deleted shows stay here for 90 days. Restore brings one back with everything it had.</p>
          </div>
          {trash !== null && trash.length > 0 && (
            <div className="flex justify-end">
              <Button variant="danger" onClick={() => setErasing('all')} disabled={busy !== null}>
                Empty recently deleted
              </Button>
            </div>
          )}
          {trash === null ? null : trash.length === 0 ? (
            <p className="text-sm text-text-muted">Nothing here. Shows you delete appear here for 90 days.</p>
          ) : (
            <Ledger>
              {trash.filter((e) => !eventId || e.id === eventId).map((e) => (
                <Ledger.Row key={e.id} edge="none" className="justify-between px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-text">{e.name}</p>
                    {e.deletedAt && <p className="font-mono text-xs tabular-nums text-text-muted">Deleted {when(e.deletedAt)}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button variant="ghost" onClick={() => setErasing(e.id)} disabled={busy === e.id}>
                      Delete permanently
                    </Button>
                    <Button onClick={() => void restore(e.id)} disabled={busy === e.id}>
                      Restore
                    </Button>
                  </div>
                </Ledger.Row>
              ))}
            </Ledger>
          )}
        </section>
      )}

      {!compact && erasing !== null && (
        <Confirm
          title={erasing === 'all' ? 'Empty recently deleted' : 'Delete permanently'}
          message={
            erasing === 'all'
              ? `${trash?.length ?? 0} shows will be erased for good. Their history in Changes stays.`
              : `"${nameOf(erasing)}" will be erased for good. This cannot be undone.`
          }
          confirmLabel={erasing === 'all' ? 'Empty recently deleted' : 'Delete permanently'}
          onCancel={() => setErasing(null)}
          onConfirm={() => void erase(erasing)}
        />
      )}

      <section className="space-y-3">
        {!compact && (
          <div className="space-y-3">
            <div>
              <h2 className="poster-head text-2xl text-text">Changes</h2>
              <p className="text-xs text-text-muted">Every save, delete and restore. Kept for a year. Notes and companions show that they changed, not what they say.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-[12rem] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" aria-hidden="true" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Filter by show or field…"
                  aria-label="Filter changes by show or field"
                  className="min-h-11 w-full rounded-control border border-line-strong bg-surface-1 py-2 pl-9 pr-3 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none sm:min-h-9"
                />
              </label>
              <MenuButton
                label="Filter by action"
                value={action}
                options={ACTION_OPTIONS}
                onChange={setAction}
                className="[&>button]:border-line-strong"
              />
              <MenuButton
                label="Sort changes"
                value={sort}
                options={SORT_OPTIONS}
                onChange={setSort}
                className="[&>button]:border-line-strong"
              />
            </div>
          </div>
        )}
        {activity === null ? null : activity.length === 0 ? (
          <p className="text-sm text-text-muted">
            {query || action !== 'all' ? 'No changes match these filters.' : 'No changes yet.'}
          </p>
        ) : (
          <>
            <Ledger>
              {groupedActivity.map((group) => (
                <React.Fragment key={group.key}>
                  <Ledger.Separator label={group.label} count={group.items.length} />
                  {group.items.map((a) => (
                    <Ledger.Row key={a.id} edge="none" className="justify-between px-4 py-2.5">
                      <div className="min-w-0">
                        <p className="text-sm text-text">{describeEntry(a, nameOf(a.eventId))}</p>
                        <p className="font-mono text-xs tabular-nums text-text-muted">{timeOnly(a.at)}</p>
                      </div>
                      {a.action !== 'undo' && a.eventId && (
                        <Button
                          variant="ghost"
                          onClick={() => void undo(a)}
                          disabled={busy !== null || (a.sensitive && locked)}
                        >
                          {a.sensitive && locked ? 'Unlock vault to undo' : 'Undo'}
                        </Button>
                      )}
                    </Ledger.Row>
                  ))}
                </React.Fragment>
              ))}
            </Ledger>
            {!compact && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-text-muted">
                <span className="font-mono tabular-nums">
                  Showing {activity.length} of {total} {total === 1 ? 'change' : 'changes'}
                </span>
                {hasMore && (
                  <Button variant="ghost" onClick={() => void loadMore()} disabled={loadingMore}>
                    {loadingMore ? 'Loading…' : `Load more (${Math.min(PAGE_SIZE, total - activity.length)})`}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
        {compact && onOpenFull && (
          <div className="pt-1">
            <button
              type="button"
              onClick={onOpenFull}
              className="inline-flex min-h-11 items-center text-xs text-accent hover:underline sm:min-h-9"
            >
              See the full log
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
