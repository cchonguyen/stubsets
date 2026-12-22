import React, { useEffect, useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { editionUrl } from '../services/manageNav';
import type { UntiedEdition, VenueTieResult } from '../server/entities/editionHealth';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';
import { HealthSection, healthChip } from './manage/HealthSection';

// Owner only, in Data health: shows that name a venue but are not tied to its shared venue record, so they do not
// link to the other shows there. "Tie to venues" ties each one an existing venue matches by name and place (logged,
// undoable from the edition's history). Names no venue matches stay listed. "New venue" gives one a new record; a
// spelling of a stored venue is better folded in with the venue merge, which keeps the spelling for later saves.
export const VenueTies: React.FC<{ onCount?: (count: number | null) => void; hideWhenEmpty?: boolean }> = ({
  onCount,
  hideWhenEmpty,
}) => {
  const [list, setList] = useState<UntiedEdition[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<VenueTieResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    canonicalApi
      .untiedEditions()
      .then((r) => {
        setList(r.editions);
        onCount?.(r.editions.length);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, []);

  const tie = async (opts: { create?: boolean; ids?: string[] } = {}) => {
    setBusy(true);
    setError(null);
    try {
      setLast(await canonicalApi.tieVenues(opts));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <HealthSection
      id="health-venue-ties"
      title="Shows not tied to a venue"
      description="These shows name a venue but are not linked to its venue record, so they do not show up with the other nights there. New saves tie themselves."
      count={list ? list.length : null}
      hideWhenEmpty={hideWhenEmpty}
      emptyText="None. Every show with a venue is tied to it."
    >
      {error && <Notice tone="error">{error}</Notice>}
      {last && (
        <p role="status" className="text-xs text-text-muted">
          Tied {last.tied.length}. {last.noMatch.length ? `${last.noMatch.length} name no stored venue yet.` : ''}{' '}
          {last.left ? `${last.left} not reached; press again.` : ''}
        </p>
      )}
      {list && list.length > 0 && (
        <>
          <div>
            <button onClick={() => void tie()} disabled={busy} className={healthChip}>
              {busy ? 'Tying…' : `Tie to venues (${list.length})`}
            </button>
          </div>
          <Ledger bare>
            {list.map((e) => (
              <Ledger.Row key={e.id} edge="needs" className="flex-wrap items-center gap-2 p-2 text-sm">
                <a href={editionUrl(e.id)} className="text-text hover:underline">
                  {e.name}
                </a>
                <span className="text-xs text-text-muted">
                  {e.venue}
                  {e.city ? `, ${e.city}` : ''}
                </span>
                {e.date && <span className="font-mono text-xs tabular-nums text-text-muted">{e.date}</span>}
                <button
                  onClick={() => void tie({ create: true, ids: [e.id] })}
                  disabled={busy}
                  className={`ml-auto ${healthChip}`}
                  title="No stored venue matches this name. Use this when it is a new venue, not a spelling of one you have."
                >
                  New venue
                </button>
              </Ledger.Row>
            ))}
          </Ledger>
        </>
      )}
    </HealthSection>
  );
};
