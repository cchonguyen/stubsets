import { useEffect, useMemo, useState, type FC } from 'react';
import { genresApi, type LineupGenresAct, type LoggedEvent } from '../services/lineupApi';
import { formatSets, genresByArtist, type ArtistGenres } from '../services/genres';
import {
  eventMatch,
  lineupDna,
  LINEUP_DNA_MIN_ACTS,
  MATCH_MIN_EVENTS,
  MATCH_MIN_SETS,
  type DnaBar,
  type DnaSegment,
  type EventMatchResult,
  type LineupDnaResult,
} from '../services/genreInsights';
import type { GenreMapEntry, GenreVocabulary } from '../server/events/genreTypes';
import { POPOVER_PANEL } from './ui/Popover';
import { SEGMENT_COLOURS as PALETTE } from './GenresRanking';

interface Props {
  eventId: string;
  refreshKey?: string | number; // Changes when the lineup changes, so the bar is worked out again.
  events?: LoggedEvent[]; // Your events, for the Event Match line.
}

// Other is a neutral token.
// A mid grey that shows in both themes (--line-strong is not a defined token, so Other drew nothing).
const OTHER_FILL = 'var(--la-text-faint)';

const pct = (share: number): string => `${Math.round(share * 100)}%`;
const noun = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// Your genre rows and the lineup's, one per act and source. The first copy wins.
function mergeRows(first: ArtistGenres[], second: ArtistGenres[]): ArtistGenres[] {
  const byKey = new Map<string, ArtistGenres>();
  for (const r of [...first, ...second]) {
    const k = `${r.key}|${r.source}`;
    if (!byKey.has(k)) byKey.set(k, r);
  }
  return [...byKey.values()];
}

// The line under the whole-bill bar (genre-taxonomy-release-2.md section 5).
function matchLine(m: EventMatchResult): string {
  const lane = m.lane.map((f) => f.name).join(' and ');
  const head = m.band === 'strong'
    ? `Strong fit for your ${lane} history`
    : m.band === 'some'
      ? `Some overlap with your ${lane} history`
      : 'Outside your usual';
  const parts = [
    m.inLane.length > 0 && `${noun(m.inLane.length, 'act', 'acts')} in your lane`,
    m.nearbyUnseen.length > 0 && `${noun(m.nearbyUnseen.length, 'nearby act', 'nearby acts')} you haven't seen`,
  ].filter((p): p is string => Boolean(p));
  return parts.length > 0 ? `${head}: ${parts.join(', ')}.` : `${head}.`;
}

interface Loaded {
  dna: LineupDnaResult;
  names: Map<string, string>;
  acts: LineupGenresAct[];
  matchRows: ArtistGenres[]; // your rows and the lineup's, for Event Match
  vocabulary: GenreVocabulary;
  map: GenreMapEntry[];
}

// The bar shows nothing until the lineup has genres; a failed request shows nothing at all.
export const LineupDna: FC<Props> = ({ eventId, refreshKey, events }) => {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [open, setOpen] = useState<string | null>(null); // 'barId|segmentKey' of the panel showing

  useEffect(() => {
    let live = true;
    setLoaded(null);
    setOpen(null);
    Promise.all([genresApi.getLineupGenres(eventId), genresApi.list()])
      .then(([lineup, list]) => {
        if (!live) return;
        const acts: LineupGenresAct[] = lineup.acts;
        if (acts.length === 0) return;
        const byArtist = genresByArtist(lineup.genres, list.vocabulary, list.map);
        const dna = lineupDna(acts, byArtist, list.vocabulary);
        setLoaded({
          dna,
          names: new Map(acts.map((a) => [a.key, a.name])),
          acts,
          matchRows: mergeRows(list.genres, lineup.genres),
          vocabulary: list.vocabulary,
          map: list.map,
        });
      })
      .catch(() => {
        if (live) setLoaded(null);
      });
    return () => {
      live = false;
    };
  }, [eventId, refreshKey]);

  const match = useMemo<EventMatchResult | null>(
    () =>
      loaded
        ? eventMatch(eventId, events ?? [], genresByArtist(loaded.matchRows, loaded.vocabulary, loaded.map), loaded.acts, loaded.vocabulary)
        : null,
    [loaded, events, eventId],
  );

  // Escape closes the open panel.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  if (!loaded) return null;
  const { dna, names } = loaded;
  const sets = match ? Number(formatSets(match.sets)) : 0;
  const floorLine = match
    ? `Event Match needs ${MATCH_MIN_SETS} sets with a genre over ${MATCH_MIN_EVENTS} events. You have ${noun(sets, 'set', 'sets')} over ${noun(match.events, 'event', 'events')}.`
    : null;
  // One colour per family across every bar: the whole bill's order first, then any family that
  // shows only on a stage bar. Other is neutral.
  const familyColours = new Map<string, string>();
  for (const bar of dna.bars) {
    for (const seg of bar.segments) {
      if (seg.key !== 'other' && !familyColours.has(seg.key)) familyColours.set(seg.key, PALETTE[familyColours.size % PALETTE.length]);
    }
  }
  const colourFor = (seg: DnaSegment): string => (seg.key === 'other' ? OTHER_FILL : familyColours.get(seg.key) ?? OTHER_FILL);
  // The Your lane and Nearby lists read A to Z (Charlie, 2026-11-27).
  const actNames = (keys: string[]) =>
    keys
      .map((k) => names.get(k) ?? k)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      .join(', ');

  return (
    <section aria-labelledby="lineup-dna-heading" className="space-y-3.5">
      <h4 id="lineup-dna-heading" className="poster-head text-lg leading-none text-text">
        Lineup DNA
      </h4>
      {dna.bars.map((bar: DnaBar) => {
        const panelFor = (seg: DnaSegment) => `${bar.id}|${seg.key}`;
        const shown = bar.segments.map((seg) => ({ seg, colour: colourFor(seg) }));
        const current = bar.segments.find((s) => open === panelFor(s));
        return (
          <div key={bar.id} className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <p className="font-display text-sm font-semibold text-text">{bar.name}</p>
              {bar.enough && (
                <span className="font-mono text-[10px] tabular-nums text-text-faint">
                  {bar.tagged}/{bar.total} tagged
                </span>
              )}
            </div>
            {!bar.enough && (
              <p className="text-xs text-text-muted">
                Lineup DNA shows once {LINEUP_DNA_MIN_ACTS} acts on the bill have a genre. {bar.tagged} do.
              </p>
            )}
            {bar.enough && (
              <>
                <div className="flex h-6 w-full gap-[2px] bg-surface-3 p-[2px]">
                  {shown.map(({ seg, colour }) => {
                    const sharePct = Math.round(seg.share * 100);
                    const isOpen = open === panelFor(seg);
                    return (
                      <button
                        key={seg.key}
                        type="button"
                        aria-label={`${seg.name}, ${pct(seg.share)} of ${bar.name}`}
                        aria-expanded={isOpen}
                        onClick={() => setOpen(isOpen ? null : panelFor(seg))}
                        style={{ width: pct(seg.share), backgroundColor: colour }}
                        className={`flex h-full min-w-0 items-center justify-center overflow-hidden transition-opacity motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                          open && !isOpen ? 'opacity-50' : 'hover:brightness-110'
                        }`}
                      >
                        {sharePct >= 12 && (
                          <span className="truncate px-1 font-mono text-[10px] font-bold tabular-nums text-on-accent drop-shadow-sm">
                            {sharePct}%
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {shown.map(({ seg, colour }) => {
                    const isOpen = open === panelFor(seg);
                    return (
                      <button
                        key={seg.key}
                        type="button"
                        onClick={() => setOpen(isOpen ? null : panelFor(seg))}
                        className={`inline-flex items-center gap-1.5 rounded-control px-1.5 py-0.5 font-mono text-[10.5px] transition-colors motion-reduce:transition-none ${
                          isOpen ? 'bg-surface-3 font-semibold text-text' : 'bg-surface-2 text-text-muted hover:text-text'
                        }`}
                      >
                        <span className="h-2 w-2 shrink-0" style={{ backgroundColor: colour }} aria-hidden="true" />
                        <span>{seg.name}</span>
                        <span className="tabular-nums text-text-faint">{pct(seg.share)}</span>
                      </button>
                    );
                  })}
                </div>
                {current && (
                  <div role="dialog" aria-label={`${current.name} in ${bar.name}`} className={`${POPOVER_PANEL} space-y-2`}>
                    <p className="font-display text-sm font-semibold">
                      {current.name} <span className="font-mono text-xs font-normal text-text-muted">· {pct(current.share)}</span>
                    </p>
                    {current.genres.length > 0 && (
                      <ul className="space-y-0.5 text-xs text-text-muted">
                        {current.genres.map((g) => (
                          <li key={g.name}>
                            {g.name} · {pct(g.share)}
                          </li>
                        ))}
                      </ul>
                    )}
                    {current.acts.length > 0 && (
                      <p className="text-xs text-text-muted">{current.acts.map((k) => names.get(k) ?? k).join(', ')}</p>
                    )}
                  </div>
                )}
                {bar.lowCoverage && (
                  <p className="text-xs text-text-muted">
                    {bar.tagged} of {bar.total} acts have a genre.
                  </p>
                )}
              </>
            )}
          </div>
        );
      })}
      {match && (
        <div
          className={`space-y-1 rounded-card border border-line border-l-[3px] bg-surface-2/50 px-3 py-2 ${
            match.enough && match.band === 'strong'
              ? 'border-l-second'
              : match.enough && match.band === 'some'
                ? 'border-l-accent-fill'
                : 'border-l-line-strong'
          }`}
        >
          <p className="text-xs font-medium text-text">{match.enough ? matchLine(match) : floorLine}</p>
          {match.enough && match.inLane.length > 0 && (
            <p className="text-xs text-text-muted">
              <span className="font-semibold text-text">Your lane:</span> {actNames(match.inLane)}
            </p>
          )}
          {match.enough && match.nearbyUnseen.length > 0 && (
            <p className="text-xs text-text-muted">
              <span className="font-semibold text-text">Nearby:</span> {actNames(match.nearbyUnseen)}
            </p>
          )}
        </div>
      )}
      <table className="sr-only">
        <caption>Lineup DNA numbers</caption>
        <thead>
          <tr>
            <th scope="col">Bar</th>
            <th scope="col">Family</th>
            <th scope="col">Share</th>
          </tr>
        </thead>
        <tbody>
          {dna.bars.flatMap((bar) => [
            <tr key={`${bar.id}-coverage`}>
              <td>{bar.name}</td>
              <td>Acts with a genre</td>
              <td>
                {bar.tagged} of {bar.total}
              </td>
            </tr>,
            ...bar.segments.map((seg) => (
              <tr key={`${bar.id}-${seg.key}`}>
                <td>{bar.name}</td>
                <td>{seg.name}</td>
                <td>{pct(seg.share)}</td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </section>
  );
};
