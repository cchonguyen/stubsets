import React, { useMemo } from 'react';
import type { LoggedEvent } from '../services/lineupApi';
import type { ArtistGenres } from '../services/genres';
import { peopleGenres } from '../services/genreInsights';
import type { GenreVocabulary } from '../server/events/genreTypes';

interface PeopleRankingProps {
  events: LoggedEvent[];
  byArtist: Map<string, ArtistGenres>;
  vocabulary?: GenreVocabulary;
  onOpenTable: (query: string) => void;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const PeopleRanking: React.FC<PeopleRankingProps> = ({
  events,
  byArtist,
  vocabulary,
  onOpenTable,
}) => {
  const locked = events.some((e) => e.peopleLocked);
  const today = new Date().toISOString().slice(0, 10);

  const peopleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of events) {
      if (e.personIds?.length) {
        e.personIds.forEach((pid, i) => {
          const name = e.companions[i];
          if (pid && name && !map.has(pid)) map.set(pid, name);
        });
      } else {
        for (const c of e.companions) {
          if (c && !map.has(c)) map.set(c, c);
        }
      }
    }
    return map;
  }, [events]);

  const res = useMemo(
    () => (locked ? { people: [], headline: null } : peopleGenres(events, byArtist, vocabulary, peopleMap, today)),
    [locked, events, byArtist, vocabulary, peopleMap, today],
  );

  if (locked) {
    return (
      <p className="rounded-card border border-dashed border-line-strong p-6 text-center text-sm text-text-muted">
        Unlock your vault to see this
      </p>
    );
  }

  if (res.people.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-line-strong p-6 text-center text-sm text-text-muted">
        Add who you went with on an event to see this.
      </p>
    );
  }

  const maxShows = Math.max(1, ...res.people.map((p) => p.shows));

  return (
    <section className="space-y-4 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
      <div className="space-y-1 border-b border-line pb-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="poster-head text-2xl leading-none text-text">People &amp; genres</h2>
          <span className="font-mono text-[10.5px] uppercase tracking-wider text-text-muted">
            {plural(res.people.length, 'companion')}
          </span>
        </div>
        {res.headline && <p className="font-display text-base font-medium text-text">{res.headline}</p>}
      </div>

      <ol className="space-y-2.5">
        {res.people.map((p, idx) => {
          const first = idx === 0;
          const pct = Math.max(8, Math.round((p.shows / maxShows) * 100));
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => onOpenTable(`with=${encodeURIComponent(p.name)}`)}
                className="group block min-h-11 w-full space-y-1.5 rounded-control px-2 py-2 text-left transition-colors row-hover motion-reduce:transition-none sm:min-h-9"
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span
                      className={`shrink-0 font-mono text-xs font-bold tabular-nums ${
                        first ? 'text-second' : 'text-accent'
                      }`}
                    >
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="truncate font-display text-base font-semibold text-text group-hover:text-accent">
                      {p.name}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-baseline gap-1 font-mono tabular-nums">
                    <span
                      className={
                        first
                          ? 'poster-head text-2xl leading-none text-second'
                          : 'text-sm font-bold text-text'
                      }
                    >
                      {p.shows}
                    </span>
                    <span className="text-[11px] text-text-muted">{p.shows === 1 ? 'show' : 'shows'}</span>
                  </span>
                </span>

                <span className="block h-2 w-full bg-surface-3">
                  <span
                    className={`block h-full ${first ? 'bg-second' : 'bg-accent-fill'}`}
                    style={{ width: `${pct}%` }}
                  />
                </span>

                {p.topGroups.length > 0 && (
                  <span className="flex flex-wrap items-center gap-1 pt-0.5">
                    {p.topGroups.map((g) => (
                      <span
                        key={g.group}
                        className="inline-flex items-center gap-1 rounded-control bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-text-muted"
                      >
                        <span className="font-semibold text-text">{g.group}</span>
                        <span className="tabular-nums text-text-faint">
                          {g.count}/{g.totalWithAnyone}
                        </span>
                      </span>
                    ))}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>

      <p className="text-[11px] text-text-faint">
        Counts each show once per scene family when any act you saw there has it.
      </p>
    </section>
  );
};
