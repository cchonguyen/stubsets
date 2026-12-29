import type { LoggedEvent } from '../server/events/types';
import { eventScale } from '../server/events/scale';
import { cityWithRegion } from '../server/events/regions';
import { normalizeName } from '../server/lineup/normalizeName';
import { eventYear } from './format';
import { eventTitle } from './series';
import { resolveArtistPortraits, type MemberPortraitsResponse } from './portraits';
import { top, yearInReview } from './stats';

// "Play your year" on Stats (docs/specs/artist-photo-showcase.md §7): the cards of the swipe story, built only from
// the member's own went events. A card without data is left out, so a quiet year can be a one-card story.

export interface StoryAct {
  key: string;
  name: string;
  /** Large (640 px) photo; without it the card shows the wash and a letter tile. */
  photo?: string;
  initials: string;
  hue: number;
}

export type StoryCard =
  | { kind: 'totals'; year: number; shows: number; acts: number; venues: number; cities: number }
  | { kind: 'mostSeen'; year: number; count: number; acts: StoryAct[] }
  | { kind: 'closing'; year: number; event: { id: string; name: string; date?: string }; act: StoryAct }
  | { kind: 'newFaces'; year: number; count: number; act?: StoryAct; actCount?: number }
  | { kind: 'longRun'; year: number; act: StoryAct; allTime: number }
  | { kind: 'poster'; year: number; shows: number; acts: number; topActs: string[] };

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function storyAct(key: string, name: string, portraits?: MemberPortraitsResponse): StoryAct {
  const r = resolveArtistPortraits({ key, name }, portraits, { size: 256 });
  const it = r.mode === 'single' ? r.items[0] : undefined;
  return { key, name, ...(it?.urlLg ? { photo: it.urlLg } : {}), initials: it?.initials ?? name.trim().charAt(0).toUpperCase(), hue: it?.hue ?? 260 };
}

// A concert named after exactly one of its acts (the same idea as the display-only inferred headliner): one day, not a
// festival, and exactly one act whose name is the event's name.
function namedAfter(e: LoggedEvent): { key: string; name: string } | null {
  if (eventScale(e).kind === 'festival') return null;
  const target = normalizeName(e.name ?? '');
  if (!target) return null;
  const hits = e.seen.filter((s) => normalizeName(s.name) === target);
  return hits.length === 1 ? hits[0] : null;
}

/** The story's cards for `year`, in order: totals, most seen, closing the year, new faces, the long run, and optional poster finale. */
export function yearStory(
  events: LoggedEvent[],
  year: number,
  portraits?: MemberPortraitsResponse,
  opts?: { includePoster?: boolean },
): StoryCard[] {
  const inYear = events.filter((e) => eventYear(e) === year);
  if (!inYear.length) return [];
  const review = yearInReview(events, year);
  const cards: StoryCard[] = [];

  cards.push({
    kind: 'totals',
    year,
    shows: inYear.length,
    acts: review.artists,
    venues: new Set(inYear.flatMap((e) => (e.venue ? [fold(e.venue)] : []))).size,
    cities: new Set(inYear.flatMap((e) => {
      const c = cityWithRegion(e.city, e.region);
      return c ? [fold(c)] : [];
    })).size,
  });

  const ranked = top(inYear, 'artist', Number.MAX_SAFE_INTEGER);
  const best = ranked[0]?.count ?? 0;
  if (best >= 2) {
    const tied = ranked.filter((r) => r.count === best).slice(0, 3);
    cards.push({ kind: 'mostSeen', year, count: best, acts: tied.map((r) => storyAct(r.key, r.label, portraits)) });
  }

  // The latest went show of the year named after one act; undated shows have no place in "closing".
  const closing = inYear
    .filter((e) => e.startDate)
    .sort((a, b) => b.startDate!.localeCompare(a.startDate!))
    .map((e) => ({ e, act: namedAfter(e) }))
    .find((x) => x.act);
  if (closing?.act) {
    cards.push({
      kind: 'closing',
      year,
      event: { id: closing.e.id, name: eventTitle(closing.e), ...(closing.e.startDate ? { date: closing.e.startDate } : {}) },
      act: storyAct(closing.act.key, closing.act.name, portraits),
    });
  }

  // First-timers: acts whose first went show is this year.
  const firstYear = new Map<string, number>();
  for (const e of events) {
    const y = eventYear(e);
    if (y === null) continue;
    for (const s of e.seen) if (!firstYear.has(s.key) || y < firstYear.get(s.key)!) firstYear.set(s.key, y);
  }
  const newKeys = new Set([...firstYear.entries()].filter(([, y]) => y === year).map(([k]) => k));
  if (newKeys.size) {
    const face = ranked.find((r) => newKeys.has(r.key) && r.count >= 2);
    cards.push({
      kind: 'newFaces',
      year,
      count: newKeys.size,
      ...(face ? { act: storyAct(face.key, face.label, portraits), actCount: face.count } : {}),
    });
  }

  // The all-time number two, when seen this year (number one already leads the Ranking tiles).
  const second = top(events, 'artist', 2)[1];
  if (second && inYear.some((e) => e.seen.some((s) => s.key === second.key))) {
    cards.push({ kind: 'longRun', year, act: storyAct(second.key, second.label, portraits), allTime: second.count });
  }
  if (opts?.includePoster) {
    cards.push({
      kind: 'poster',
      year,
      shows: inYear.length,
      acts: review.artists,
      topActs: ranked.slice(0, 6).map((r) => r.label),
    });
  }
  return cards;
}
