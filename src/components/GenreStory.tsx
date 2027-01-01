import React, { useMemo, useState } from 'react';
import type { LoggedEvent } from '../services/lineupApi';
import type { ArtistGenres } from '../services/genres';
import {
  FIRSTS_MIN_SETS,
  genreByKind,
  genreBySeason,
  genreFirsts,
  genreLabel,
  genreMilestones,
  genreRange,
  newThisYear,
  outsideLane,
} from '../services/genreInsights';
import type { GenreVocabulary } from '../server/events/genreTypes';
import { GenreConstellation } from './GenreConstellation';
import { GenreYearsChart } from './GenreYearsChart';
import { SEGMENT_COLOURS } from './GenresRanking';
import { Pill } from './ui/Pill';
import { Popover } from './ui/Popover';
import { PostIt } from './ui/PostIt';

// Count tiles are post-its (docs/specs/landing-look.md): tilts and tones repeat in this order.
const NOTE_TILTS = [-1.25, 1, -0.75, 1.25, -0.5, 0.75];
const NOTE_TONES = ['paper', 'second', 'accent', 'paper', 'second', 'accent'] as const;

interface GenreStoryProps {
  events: LoggedEvent[];
  byArtist: Map<string, ArtistGenres>;
  vocabulary?: GenreVocabulary;
  mapGroups: string[];
  today: string;
  onOpenEvent?: (id: string) => void;
  onOpenConstellation?: () => void;
}

function formatDate(d: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, {
      timeZone: 'UTC',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }
  if (/^\d{4}-\d{2}$/.test(d)) {
    return new Date(`${d}-01T12:00:00Z`).toLocaleDateString(undefined, {
      timeZone: 'UTC',
      month: 'short',
      year: 'numeric',
    });
  }
  return d;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export const GenreStory: React.FC<GenreStoryProps> = ({
  events,
  byArtist,
  vocabulary,
  mapGroups,
  today,
  onOpenEvent,
  onOpenConstellation,
}) => {
  const firsts = useMemo(() => genreFirsts(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const newStyles = useMemo(() => newThisYear(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const milestones = useMemo(
    () => genreMilestones(events, byArtist, vocabulary, today),
    [events, byArtist, vocabulary, today],
  );
  const range = useMemo(
    () => genreRange(events, byArtist, vocabulary, today, mapGroups),
    [events, byArtist, vocabulary, today, mapGroups],
  );
  const label = useMemo(() => genreLabel(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const byKind = useMemo(() => genreByKind(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const bySeason = useMemo(() => genreBySeason(events, byArtist, vocabulary, today), [events, byArtist, vocabulary, today]);
  const outside = useMemo(() => outsideLane(events, byArtist, vocabulary), [events, byArtist, vocabulary]);
  const [constellationOpen, setConstellationOpen] = useState(false);

  if (firsts.knownSets < FIRSTS_MIN_SETS) return null;

  const year = today.slice(0, 4);

  return (
    <section className="space-y-4">
      <h2 className="poster-head text-2xl text-text">Your genre story</h2>

      <div className="space-y-4 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
        <div className="border-b border-line pb-2">
          <h3 className="poster-head text-xl leading-none text-text">How each genre found you</h3>
          <p className="mt-1 text-xs text-text-muted">
            Counts any set where the act has the genre. Dates are the first you logged.
          </p>
        </div>

        <ol className="relative ml-2 space-y-2.5 border-l-2 border-line-strong pl-4">
          {firsts.items.map((item, idx) => {
            const actsLine =
              item.moreCount > 0 ? `${item.acts.join(', ')} and ${item.moreCount} more` : item.acts.join(' & ');
            const text = `${actsLine} at ${item.eventName}`;
            const first = idx === 0;
            return (
              <li key={item.group} className="relative flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm">
                <span
                  aria-hidden="true"
                  className={`absolute -left-[22px] top-1.5 h-2.5 w-2.5 ${first ? 'bg-second' : 'bg-accent-fill'}`}
                />
                <span className="poster-head w-12 shrink-0 text-xl leading-none tabular-nums text-text">
                  {item.year}
                </span>
                <span
                  className="min-w-0 truncate font-display text-[15px] font-semibold text-text sm:w-52 sm:shrink-0"
                  title={item.group}
                >
                  {item.group}
                </span>
                {onOpenEvent ? (
                  <button
                    type="button"
                    onClick={() => onOpenEvent(item.eventId)}
                    className="min-h-11 text-left text-xs text-text-muted hover:text-accent sm:min-h-8"
                  >
                    {text}
                  </button>
                ) : (
                  <span className="text-xs text-text-muted">{text}</span>
                )}
              </li>
            );
          })}
        </ol>

        {newStyles.length > 0 && (
          <div className="space-y-2 border-t border-dashed border-perf pt-3">
            <h4 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              New to you in {year}
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {newStyles.map((s) => (
                <Pill key={s.key} tone="accent">
                  {s.name}
                </Pill>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-3 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
          <div className="border-b border-line pb-2">
            <h3 className="poster-head text-xl leading-none text-text">Milestones</h3>
            <p className="mt-1 text-xs text-text-muted">Counts any set where the act has the genre.</p>
          </div>

          {milestones.reached.length > 0 && (
            <ul className="space-y-2">
              {milestones.reached.map((m) => {
                const detail = `${m.actName} at ${m.eventName}${m.date ? `, ${formatDate(m.date)}` : ''}`;
                return (
                  <li
                    key={`${m.group}-${m.mark}`}
                    className="flex items-start gap-3 rounded-card border border-line border-l-[3px] border-l-second bg-surface-2 px-3 py-2 text-xs"
                  >
                    <span className="poster-head shrink-0 text-2xl leading-none tabular-nums text-second">
                      {ordinal(m.mark)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-display text-sm font-semibold text-text">{m.group} set</p>
                      {onOpenEvent ? (
                        <button
                          type="button"
                          onClick={() => onOpenEvent(m.eventId)}
                          className="mt-0.5 inline-flex min-h-9 items-center text-left text-text-muted hover:text-accent"
                        >
                          {detail}
                        </button>
                      ) : (
                        <p className="mt-0.5 text-text-muted">{detail}</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {milestones.anniversaries.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {milestones.anniversaries.map((a) => (
                <Pill key={a.group} tone="accent">
                  {a.years} years of {a.group.toLowerCase()}
                </Pill>
              ))}
            </div>
          )}

          {milestones.nextUp && (
            <div className="hatch rounded-card border border-line px-3 py-2 text-xs text-text-muted">
              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-accent">Next up · </span>
              Your <strong className="text-text">{ordinal(milestones.nextUp.mark)}</strong>{' '}
              {milestones.nextUp.group.toLowerCase()} set is{' '}
              <strong className="text-text">
                {milestones.nextUp.remaining} {milestones.nextUp.remaining === 1 ? 'set' : 'sets'}
              </strong>{' '}
              away.
            </div>
          )}

          {milestones.reached.length === 0 && milestones.anniversaries.length === 0 && !milestones.nextUp && (
            <p className="text-xs text-text-muted">Your first genre milestone arrives at 10 sets.</p>
          )}
        </div>

        <div className="space-y-3 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <h3 className="poster-head text-xl leading-none text-text">Your range</h3>
            {label && (
              <Popover label={label.label} align="end" content={<span className="text-xs">{label.rule}</span>}>
                <Pill tone="accent">{label.label}</Pill>
              </Popover>
            )}
          </div>

          <div className="flex items-baseline gap-2.5">
            <span className="poster-head text-3xl leading-none tabular-nums text-accent">
              {range.seenGroupCount}/{range.totalGroupCount}
            </span>
            <p className="text-sm font-medium text-text">
              groups ({range.styleCount} {range.styleCount === 1 ? 'genre' : 'genres'})
            </p>
          </div>

          {range.squares.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {range.squares.map((s) => (
                <span
                  key={s.group}
                  title={s.group}
                  aria-label={`${s.group}: ${s.seen ? 'seen' : 'not yet'}`}
                  className={`h-4 w-4 rounded-control ${
                    s.seen ? 'bg-accent-fill' : 'border border-dashed border-line-strong bg-surface-3'
                  }`}
                />
              ))}
            </div>
          )}

          {range.topGroup && (
            <p className="text-xs text-text-muted">
              Your top genre, {range.topGroup.name.toLowerCase()}, is {Math.round(range.topGroup.share * 100)}% of your
              sets.
            </p>
          )}

          {range.missingGroups.length >= 1 && range.missingGroups.length <= 4 && (
            <p className="text-xs text-text-muted">
              Not yet: {range.missingGroups.map((g) => g.toLowerCase()).join(', ')}.
            </p>
          )}

          <p className="text-[11px] text-text-faint">Shares split each set across its act&apos;s genres by weight.</p>
        </div>
      </div>

      <GenreYearsChart events={events} byArtist={byArtist} vocabulary={vocabulary} today={today} />

      {outside.enough && outside.items.length > 0 && (
        <div className="space-y-3 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
          <h3 className="poster-head text-xl leading-none text-text">One step outside your lane</h3>
          <ul className="space-y-2">
            {outside.items.map((item) => (
              <li
                key={item.key}
                className="rounded-card border border-line border-l-[3px] border-l-second bg-surface-2 px-3 py-2 text-xs"
              >
                <p className="font-display text-sm font-semibold text-text">
                  {item.name} <span className="font-sans text-xs font-normal text-text-muted">next to your {item.via.name}</span>
                </p>
                {item.acts.length > 0 && (
                  <p className="mt-0.5 text-text-muted">On your list: {item.acts.map((a) => a.name).join(', ')}</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!constellationOpen && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => (onOpenConstellation ? onOpenConstellation() : setConstellationOpen(true))}
            className="min-h-11 text-xs font-medium text-accent underline underline-offset-4 hover:text-text sm:min-h-9"
          >
            Open the Constellation
          </button>
        </div>
      )}

      {constellationOpen && (
        <GenreConstellation
          events={events}
          byArtist={byArtist}
          vocabulary={vocabulary}
          onOpenEvent={onOpenEvent}
          onClose={() => setConstellationOpen(false)}
        />
      )}

      {byKind.bars.length > 0 && (
        <div className="space-y-3.5 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
          <div className="border-b border-line pb-2">
            <h3 className="poster-head text-xl leading-none text-text">By kind of night</h3>
            {byKind.headline && <p className="mt-1 font-display text-base font-medium text-text">{byKind.headline}</p>}
          </div>
          <ul className="space-y-3">
            {byKind.bars.map((bar) => {
              const top4 = bar.segments.slice(0, 4);
              const otherShare = bar.segments.slice(4).reduce((sum, s) => sum + s.share, 0);
              const segs = otherShare > 0 ? [...top4, { group: 'Other', sets: 0, share: otherShare }] : top4;
              return (
                <li key={bar.label} className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-display text-[15px] font-semibold text-text">
                      {bar.label} <span className="font-mono text-[11px] font-normal text-text-muted">({bar.knownSets} sets)</span>
                    </span>
                    <span className="font-mono tabular-nums text-text-muted">
                      <strong className="text-text">{bar.topGroup}</strong> {Math.round((bar.segments[0]?.share ?? 0) * 100)}%
                    </span>
                  </div>
                  <div className="flex h-5 gap-[2px] overflow-hidden bg-surface-3 p-[2px]">
                    {segs.map((seg, i) => {
                      const pctVal = Math.round(seg.share * 100);
                      const colour = seg.group === 'Other' ? 'var(--la-text-faint)' : SEGMENT_COLOURS[i % SEGMENT_COLOURS.length];
                      return (
                        <div
                          key={seg.group}
                          title={`${seg.group}: ${pctVal}%`}
                          className="flex h-full items-center justify-center overflow-hidden"
                          style={{
                            width: `${seg.share * 100}%`,
                            backgroundColor: colour,
                          }}
                        >
                          {pctVal >= 12 && (
                            <span className="truncate px-1 font-mono text-[9.5px] font-bold tabular-nums text-on-accent">
                              {pctVal}%
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {bySeason.tiles.some((t) => t.knownSets > 0) && (
        <div className="space-y-3 rounded-card border border-line-strong bg-surface-1 p-4 sm:p-5">
          <div className="border-b border-line pb-2">
            <h3 className="poster-head text-xl leading-none text-text">By season</h3>
            {bySeason.headline && <p className="mt-1 font-display text-base font-medium text-text">{bySeason.headline}</p>}
          </div>
          <div className="grid grid-cols-2 gap-4 pt-2 sm:grid-cols-4">
            {bySeason.tiles.map((tile, i) => (
              <PostIt key={tile.label} tilt={NOTE_TILTS[i % NOTE_TILTS.length]} tone={NOTE_TONES[i % NOTE_TONES.length]} delay={i * 0.06} className="h-full space-y-1 !p-3">
                <p className="font-mono text-[11px] font-semibold uppercase tracking-wider">
                  {tile.label}
                </p>
                {tile.enough && tile.topGroup ? (
                  <>
                    <p className="poster-head truncate text-2xl">{tile.topGroup.name}</p>
                    <p className="font-mono text-xs tabular-nums opacity-75">
                      {Math.round(tile.topGroup.share * 100)}% of {tile.knownSets} sets
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-xs font-medium">Not enough yet</p>
                    <p className="font-mono text-[11px] tabular-nums opacity-75">
                      {tile.knownSets} {tile.knownSets === 1 ? 'set' : 'sets'} so far
                    </p>
                  </>
                )}
              </PostIt>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
