import React, { useMemo } from 'react';
import type { LoggedEvent } from '../services/lineupApi';
import type { ArtistGenres } from '../services/genres';
import {
  allGoneQuiet,
  cooling,
  rising,
  RISING_MIN_SETS,
} from '../services/genreInsights';
import { spotlightCards } from '../services/spotlight';
import type { GenreVocabulary } from '../server/events/genreTypes';
import { isModifiedClick } from '../services/manageNav';
import { SpotlightPanel } from './SpotlightPanel';
import type { MemberPortraitsResponse } from '../services/portraits';

interface LatelyCardProps {
  events: LoggedEvent[];
  byArtist: Map<string, ArtistGenres>;
  vocabulary?: GenreVocabulary;
  today: string;
  onOpenEvent?: (id: string) => void;
  portraits?: Partial<MemberPortraitsResponse> | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function formatMonthYear(d: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'long', year: 'numeric' });
  }
  if (/^\d{4}-\d{2}$/.test(d)) {
    return new Date(`${d}-01T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'long', year: 'numeric' });
  }
  return d;
}

export const LatelyCard: React.FC<LatelyCardProps> = ({
  events,
  byArtist,
  vocabulary,
  today,
  onOpenEvent,
  portraits,
}) => {
  const risingRes = useMemo(() => rising(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const coolingItems = useMemo(() => cooling(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const allQuiet = useMemo(() => allGoneQuiet(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const quiet = allQuiet[0] ?? null;
  const cards = useMemo(() => spotlightCards({ events, byArtist, today }), [events, byArtist, today]);

  const hasLeft = byArtist.size > 0;
  const hasRight = Boolean(quiet) || cards.length > 0;
  if (!hasLeft && !hasRight) return null;
  const top = risingRes.items[0];
  const maxBar = Math.max(1, ...risingRes.items.flatMap((i) => [i.beforeSets, i.recentSets]));
  const maxCool = Math.max(1, ...coolingItems.flatMap((c) => [c.beforeSets, c.recentSets]));

  return (
    <section className="space-y-4 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
      <div className={`grid gap-6 ${hasLeft && hasRight ? 'sm:grid-cols-2' : ''}`}>
        {hasLeft && (
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2">
              <h2 className="poster-head text-2xl leading-none text-text">Lately</h2>
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                12-mo momentum
              </span>
            </div>

            {risingRes.recentKnownSets < RISING_MIN_SETS ? (
              <p className="text-sm text-text-muted">
                Not enough shows in the last 12 months to call a trend yet. You&apos;ve logged{' '}
                {plural(risingRes.recentKnownSets, 'set')} since {formatMonthYear(risingRes.windowStart)}.
              </p>
            ) : risingRes.items.length === 0 ? (
              <p className="text-sm text-text-muted">No genre has really taken off in the last 12 months.</p>
            ) : (
              <div className="space-y-3.5">
                {top && (
                  <div className="space-y-1">
                    <p className="font-display text-xl font-semibold leading-snug text-text">
                      Lately you&apos;re into <span className="text-second">{top.name.toLowerCase()}</span>.
                    </p>
                    <p className="text-xs leading-relaxed text-text-muted">
                      {plural(Math.round(top.recentSets), 'set')} across {plural(top.recentEvents, 'event')} in the last
                      12 months, up from {Math.round(top.beforeSets)} the 12 months before.
                      {top.topArtists.length > 0 &&
                        ` ${top.topArtists.map((a) => a.name).join(' and ')} did most of it.`}
                    </p>
                  </div>
                )}

                <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wider text-text-faint">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 bg-line-strong" aria-hidden="true" />
                    Prior 12 mo
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 bg-accent-fill" aria-hidden="true" />
                    Last 12 mo
                  </span>
                </div>

                <ol className="space-y-3">
                  {risingRes.items.map((item, idx) => {
                    const before = Math.round(item.beforeSets);
                    const recent = Math.round(item.recentSets);
                    const delta = recent - before;
                    const lead = idx === 0;
                    return (
                      <li key={item.key} className="space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="truncate font-display text-[15px] font-semibold text-text">{item.name}</span>
                          <span className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
                            <span className="text-text-muted">
                              {before} → <strong className="text-text">{recent}</strong>
                            </span>
                            {delta > 0 && (
                              <span className="rounded-control bg-good-soft px-1.5 py-px text-[10px] font-bold text-good">
                                +{delta}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="space-y-1">
                          <div className="h-1.5 bg-surface-3">
                            <div
                              className="h-1.5 bg-line-strong"
                              style={{ width: `${Math.min(100, (item.beforeSets / maxBar) * 100)}%` }}
                            />
                          </div>
                          <div className="h-2 bg-surface-3">
                            <div
                              className={`h-2 ${lead ? 'bg-second' : 'bg-accent-fill'}`}
                              style={{ width: `${Math.min(100, (item.recentSets / maxBar) * 100)}%` }}
                            />
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {coolingItems.length > 0 && (
              <div className="space-y-2 border-t border-dashed border-perf pt-3">
                <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  Cooling off
                </h3>
                <ul className="space-y-2 text-xs">
                  {coolingItems.map((c) => {
                    const before = Math.round(c.beforeSets);
                    const recent = Math.round(c.recentSets);
                    const delta = recent - before;
                    return (
                      <li key={c.key} className="space-y-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-medium text-text">{c.name}</span>
                          <span className="flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-text-muted">
                            <span>
                              {before} → {recent}
                            </span>
                            {delta < 0 && (
                              <span className="rounded-control bg-surface-3 px-1 py-px text-[10px] font-semibold text-text-muted">
                                −{Math.abs(delta)}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="flex h-1.5 items-center gap-0.5 bg-surface-3">
                          <span
                            className="block h-full bg-accent-fill/55"
                            style={{ width: `${Math.min(100, (c.recentSets / maxCool) * 100)}%` }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <p className="text-[11px] text-text-faint">
              A genre shows here only with at least 5 sets across 3 events in the last 12 months.
            </p>
          </div>
        )}

        {hasRight && (
          <div className={`space-y-4 ${hasLeft ? 'sm:border-l sm:border-line sm:pl-6' : ''}`}>
            {quiet && (
              <div className="hatch space-y-2 rounded-card border border-line-strong bg-surface-2/60 p-3.5">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="poster-head text-lg leading-none text-text">Gone quiet</h3>
                  <span className="font-mono text-[10px] uppercase tracking-wider text-text-muted">
                    Since {formatMonthYear(quiet.lastDate ?? quiet.lastSortDate)}
                  </span>
                </div>
                <p className="font-display text-base font-semibold leading-snug text-text">
                  No {quiet.name.toLowerCase()} set since {formatMonthYear(quiet.lastDate ?? quiet.lastSortDate)}.
                </p>
                <p className="text-xs text-text-muted">
                  Last one: <strong className="text-text">{quiet.lastAct}</strong> at {quiet.lastEvent} ({quiet.sets}{' '}
                  before that).
                </p>
                <a
                  href="?view=genres"
                  onClick={(e) => {
                    if (isModifiedClick(e)) return;
                    e.preventDefault();
                    window.history.pushState(null, '', '?view=genres');
                    window.dispatchEvent(new PopStateEvent('popstate'));
                  }}
                  className="inline-flex min-h-9 items-center font-mono text-[11px] font-semibold uppercase tracking-wider text-accent hover:underline"
                >
                  Open {quiet.name} in Genres →
                </a>
              </div>
            )}

            {cards.length > 0 && (
              <div className={quiet ? 'border-t border-line pt-3.5' : ''}>
                <SpotlightPanel cards={cards} onOpenEvent={onOpenEvent} portraits={portraits} />
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
