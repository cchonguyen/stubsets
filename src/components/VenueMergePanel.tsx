import React, { useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { formatPlaceLabel } from '../services/placeAutofill';
import type { VenueGroup, VenueRef } from '../server/canon/venueMerge';
import { Ledger } from './ui/Ledger';

const place = (v: VenueRef) => formatPlaceLabel(v) || 'No place';
const shows = (n: number) => `${n} ${n === 1 ? 'edition' : 'editions'}`;

// Manage > Venues > Duplicate venues (plan 73.3, venueMerge.ts): same-named shared venues in one place, merged into
// the fullest record. Each edition move is logged and can be undone from that edition's Changes.
export const VenueMergePanel: React.FC = () => {
  const [groups, setGroups] = useState<VenueGroup[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setBusy('load');
    try {
      setGroups((await canonicalApi.venueMergePlan()).groups);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check the venues.');
    } finally {
      setBusy(null);
    }
  };

  // One group per call; a call that ran out of request budget reports what is left, so it repeats until done.
  const mergeGroup = async (g: VenueGroup): Promise<{ moved: number; aliases: number }> => {
    let moved = 0;
    let aliases = 0;
    for (let tries = 0; tries < 10; tries++) {
      const r = await canonicalApi.venueMergeApply({ keepId: g.keep.id, dropIds: g.drop.map((d) => d.id) });
      moved += r.moved.length;
      aliases += r.aliases;
      if (r.left === 0) break;
    }
    return { moved, aliases };
  };

  const run = async (list: VenueGroup[], key: string) => {
    setBusy(key);
    setNotice(null);
    try {
      let moved = 0;
      let aliases = 0;
      for (const g of list) {
        const r = await mergeGroup(g);
        moved += r.moved;
        aliases += r.aliases;
      }
      setNotice(
        moved === 0 && aliases > 0
          ? `Consolidated ${aliases} ${aliases === 1 ? 'alias' : 'aliases'} across ${list.length} ${list.length === 1 ? 'venue' : 'venues'}.`
          : `Merged ${list.length} ${list.length === 1 ? 'venue' : 'venues'}; ${shows(moved)} moved${aliases > 0 ? `, ${aliases} ${aliases === 1 ? 'alias' : 'aliases'} consolidated` : ''}. Each move can be undone from the edition's Changes.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not merge the venues.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Duplicate venues" className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-normal text-text">Duplicate venues</h3>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void load()}
          className="min-h-11 rounded-control border border-line-strong px-2.5 py-1 text-xs text-text hover:bg-surface-2 disabled:opacity-50 sm:min-h-9"
        >
          {busy === 'load' ? 'Checking…' : groups ? 'Check again' : 'Check venues'}
        </button>
      </div>
      {!groups && <p className="text-xs text-text-muted">Finds shared venues saved more than once with the same name in the same place. Nothing changes until you press Merge.</p>}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {notice && <p role="status" className="text-sm text-text-muted">{notice}</p>}
      {groups && groups.length === 0 && <p className="text-sm text-text-muted">No duplicate venues.</p>}
      {groups && groups.length > 0 && (
        <>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void run(groups, 'all')}
            className="min-h-11 rounded-control border border-transparent bg-accent-tint px-2.5 py-1 font-mono text-xs tabular-nums text-text hover:bg-row-hover disabled:opacity-50 sm:min-h-9"
          >
            {busy === 'all' ? 'Merging…' : `Merge all (${groups.length})`}
          </button>
          <Ledger>
            {groups.map((g) => (
              <Ledger.Row key={g.keep.id} edge="none" className="flex-col items-stretch gap-1 px-3 py-2 text-sm">
                <span className="block text-text">
                  <span className="font-medium">{g.keep.name}</span>
                  <span className="text-text-muted"> · keeps {place(g.keep)} ({shows(g.keep.editions)})</span>
                </span>
                {g.drop.map((d) => (
                  <span key={d.id} className="block text-xs text-text-muted">
                    merges “{d.name}” · {place(d)} ({shows(d.editions)})
                  </span>
                ))}
                <span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void run([g], g.keep.id)}
                    className="min-h-11 rounded-control border border-line-strong px-2.5 py-1 text-xs text-text hover:bg-surface-2 disabled:opacity-50 sm:min-h-9"
                  >
                    {busy === g.keep.id ? 'Merging…' : 'Merge'}
                  </button>
                </span>
              </Ledger.Row>
            ))}
          </Ledger>
        </>
      )}
    </section>
  );
};
