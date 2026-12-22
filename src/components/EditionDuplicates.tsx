import React, { useEffect, useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { editionUrl } from '../services/manageNav';
import type { EditionDuplicateGroup } from '../server/entities/editionHealth';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';
import { HealthSection, healthChip } from './manage/HealthSection';

// Owner only, in Data health: shared editions that start on the same day at the same venue, so they are probably one
// night stored twice. "Keep this one" merges the others into it through the edition merge (logged, undoable). When
// the facts disagree the merge refuses and says so; open the edition and use "Merge with…" to choose each fact.
export const EditionDuplicates: React.FC<{ onCount?: (count: number | null) => void; hideWhenEmpty?: boolean }> = ({
  onCount,
  hideWhenEmpty,
}) => {
  const [groups, setGroups] = useState<EditionDuplicateGroup[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    canonicalApi
      .editionDuplicates()
      .then((r) => {
        setGroups(r.groups);
        onCount?.(r.groups.length);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, []);

  const keep = async (group: EditionDuplicateGroup, keepId: string) => {
    setBusy(keepId);
    setError(null);
    try {
      const dropIds = group.editions.map((e) => e.id).filter((id) => id !== keepId);
      await canonicalApi.mergeEditions(keepId, { dropIds, reason: 'same day and venue (Data health)' });
      await load();
    } catch (err) {
      setError(`${err instanceof Error ? err.message : String(err)} Open the edition and use "Merge with…" to pick each fact.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <HealthSection
      id="health-editions"
      title="Editions stored twice"
      description="Shared editions on the same day at the same venue. Keep one and the others merge into it; members' logs follow. Undo from the edition's history."
      count={groups ? groups.length : null}
      hideWhenEmpty={hideWhenEmpty}
      emptyText="None. No two editions share a day and a venue."
    >
      {error && <Notice tone="error">{error}</Notice>}
      {groups && groups.length > 0 && (
        <Ledger bare>
          {groups.map((g) => (
            <Ledger.Row key={g.editions.map((e) => e.id).join('|')} edge="needs" className="flex-col items-stretch gap-2 p-2.5">
              <p className="font-mono text-xs tabular-nums text-text-muted">{g.date}</p>
              <ul className="space-y-1">
                {g.editions.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <a href={editionUrl(e.id)} className="text-text hover:underline">
                      {e.name}
                    </a>
                    {e.venue && <span className="text-xs text-text-muted">{e.venue}</span>}
                    <span className="text-xs text-text-muted">{e.hasLineup ? 'has lineup' : 'no lineup'}</span>
                    <button onClick={() => void keep(g, e.id)} disabled={busy !== null} className={healthChip}>
                      {busy === e.id ? 'Merging…' : 'Keep this one'}
                    </button>
                  </li>
                ))}
              </ul>
            </Ledger.Row>
          ))}
        </Ledger>
      )}
    </HealthSection>
  );
};
