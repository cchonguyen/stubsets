import React, { useEffect, useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import type { SeriesHealthIssue } from '../server/entities/seriesHealth';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';
import { HealthSection, healthChip } from './manage/HealthSection';

// Series health in Data health, owner only (docs/specs/series-sync.md, Rule 2): shared series with no brand or not
// built from their brand, and editions with no series. Each has one offer; nothing changes without a tap, and every
// fix can be undone from History.
export const SeriesHealth: React.FC<{ onCount?: (count: number | null) => void; hideWhenEmpty?: boolean }> = ({
  onCount,
  hideWhenEmpty,
}) => {
  const [issues, setIssues] = useState<SeriesHealthIssue[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    canonicalApi
      .seriesHealth()
      .then((r) => {
        setIssues(r.issues);
        onCount?.(r.issues.length);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, []);

  const fix = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      const { results } = await canonicalApi.fixSeriesIssue(id);
      const failed = results.find((r) => r.outcome === 'failed' || r.outcome === 'missing');
      if (failed) setError(`Step ${failed.step} did not apply${failed.note ? `: ${failed.note}` : '.'}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <HealthSection
      id="health-series"
      title="Shared series"
      description="Series with no brand, names not built from their brand, and editions with no series. Each fix is one tap and can be undone from History."
      count={issues ? issues.length : null}
      hideWhenEmpty={hideWhenEmpty}
      emptyText="None. Every shared series has a brand, and every recurring edition has a series."
    >
      {error && <Notice tone="error">{error}</Notice>}
      {issues && issues.length > 0 && (
        <Ledger bare>
          {issues.map((i) => (
            <Ledger.Row key={i.id} edge="needs" className="flex-col items-stretch gap-2 p-2.5">
              <p className="text-sm text-text">{i.title}</p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-text-muted">{i.offer}</span>
                <button onClick={() => void fix(i.id)} disabled={busy !== null} className={healthChip}>
                  {busy === i.id ? 'Fixing…' : 'Fix'}
                </button>
              </div>
            </Ledger.Row>
          ))}
        </Ledger>
      )}
    </HealthSection>
  );
};
