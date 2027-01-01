import type { LoggedEvent } from '../server/events/types';
import type { EventKind } from '../server/events/types';
import type { Badge, BadgeId } from './badges';
import { actsInOrder } from './table';
import type { AgendaBlock, TimelineModel } from './timeline';

// Pure client-side helpers for the Graphic Rhythm Feed Agenda view:
// 12-month VU-meter scrubber density, year masthead summaries, empty-month gap
// duration labels, festival anchor classification, primary artist media lookup,
// concise factual weather readouts, and high-signal personal badge curation.
// Never guesses or invents missing data.

export interface MonthDensitySlot {
  month: number; // 1..12
  shows: number;
  festivals: number;
  acts: number;
  hasUpcoming: boolean;
  hasConfirm: boolean;
}

export interface YearMonthDensity {
  year: number;
  months: MonthDensitySlot[];
  totalShows: number;
  totalFestivals: number;
  totalActs: number;
  peakMonth: number | null; // 1..12 or null when 0 shows
  peakCount: number;
}

export interface YearMastheadStats {
  shows: number;
  festivals: number;
  acts: number;
  upcoming: number;
  toConfirm: number;
}

export interface AgendaWeatherReadout {
  tempLabel: string; // e.g. "76°F" or "52–76°F"
  kind: 'rain' | 'hot' | 'cold' | null;
}

export const isFestivalCard = (
  event: Pick<LoggedEvent, 'editionFormat'>,
  kind?: EventKind,
): boolean =>
  kind === 'festival' ||
  event.editionFormat === 'festival' ||
  event.editionFormat === 'camping_festival';

export function agendaYears(blocks: AgendaBlock[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const b of blocks) {
    if (b.kind === 'year' && !seen.has(b.year)) {
      seen.add(b.year);
      out.push(b.year);
    }
  }
  return out;
}

export function yearMonthDensity(model: TimelineModel, year: number): YearMonthDensity {
  const months: MonthDensitySlot[] = Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    shows: 0,
    festivals: 0,
    acts: 0,
    hasUpcoming: false,
    hasConfirm: false,
  }));

  let totalShows = 0;
  let totalFestivals = 0;
  let totalActs = 0;

  for (const span of model.spans) {
    const y = Number(span.first.slice(0, 4));
    if (y !== year) continue;
    const m = Number(span.first.slice(5, 7));
    if (m < 1 || m > 12) continue;
    const slot = months[m - 1];
    slot.shows += 1;
    slot.acts += span.acts;
    const fest = isFestivalCard(span.event, span.kind);
    if (fest) {
      slot.festivals += 1;
      totalFestivals += 1;
    }
    if (span.attendance === 'upcoming') slot.hasUpcoming = true;
    if (span.attendance === 'confirm') slot.hasConfirm = true;
    totalShows += 1;
    totalActs += span.acts;
  }

  for (const p of model.partial) {
    if (p.year !== year || !p.month || p.month < 1 || p.month > 12) continue;
    const slot = months[p.month - 1];
    slot.shows += 1;
    slot.acts += p.event.seen.length;
    const fest = isFestivalCard(p.event, p.kind);
    if (fest) {
      slot.festivals += 1;
      totalFestivals += 1;
    }
    if (p.attendance === 'upcoming') slot.hasUpcoming = true;
    if (p.attendance === 'confirm') slot.hasConfirm = true;
    totalShows += 1;
    totalActs += p.event.seen.length;
  }

  let peakMonth: number | null = null;
  let peakCount = 0;
  for (const s of months) {
    if (s.shows > peakCount) {
      peakCount = s.shows;
      peakMonth = s.month;
    }
  }

  return { year, months, totalShows, totalFestivals, totalActs, peakMonth, peakCount };
}

export function yearBlockStats(items: AgendaBlock[]): YearMastheadStats {
  let shows = 0;
  let festivals = 0;
  let acts = 0;
  let upcoming = 0;
  let toConfirm = 0;

  for (const block of items) {
    if (block.kind !== 'month') continue;
    for (const row of block.rows) {
      if (row.kind === 'today') continue;
      shows += 1;
      const item = row.kind === 'span' ? row.span : row.partial;
      if (isFestivalCard(item.event, item.kind)) festivals += 1;
      acts += item.event.seen.length;
      if (item.attendance === 'upcoming') upcoming += 1;
      if (item.attendance === 'confirm') toConfirm += 1;
    }
  }
  return { shows, festivals, acts, upcoming, toConfirm };
}

export function gapDurationLabel(gap: Extract<AgendaBlock, { kind: 'gap' }>): string {
  const fromIdx = gap.from.year * 12 + (gap.from.month - 1);
  const toIdx = gap.to.year * 12 + (gap.to.month - 1);
  const count = Math.max(1, toIdx - fromIdx + 1);
  if (count === 1) return '1 quiet month';
  if (count < 12) return `${count} quiet months`;
  const years = Math.floor(count / 12);
  const rem = count % 12;
  if (rem === 0) return `${years} ${years === 1 ? 'year' : 'years'} quiet`;
  return `${years} yr ${rem} mo quiet`;
}

// Primary artist for concert portrait lookup (matches TableCardGrid precedence).
export function primaryAgendaArtist(event: LoggedEvent): { key: string; name: string } | null {
  const ordered = actsInOrder(event.seen);
  const headliner = ordered.find((s) => s.role === 'headliner');
  if (headliner) return { key: headliner.key, name: headliner.name };
  if (event.editionArtistKeys?.length === 1) {
    const key = event.editionArtistKeys[0];
    const match = event.seen.find((s) => s.key === key);
    return { key, name: match?.name ?? key };
  }
  if (event.seriesKind === 'concert' && !event.seriesBrand && event.seriesArtistKeys?.length === 1) {
    const key = event.seriesArtistKeys[0];
    const match = event.seen.find((s) => s.key === key);
    return { key, name: match?.name ?? key };
  }
  if (event.seen.length === 1) return { key: event.seen[0].key, name: event.seen[0].name };
  return null;
}

const HOT_C = 35; // 95°F (matches badges.ts)
const COLD_C = (45 - 32) * (5 / 9); // 45°F
const RAIN_MM = 1;
const RAIN_CODES = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

const cToF = (c: number) => Math.round((c * 9) / 5 + 32);

export function agendaWeatherSummary(event: Pick<LoggedEvent, 'weather' | 'daysAttended'>): AgendaWeatherReadout | null {
  const all = event.weather?.days ?? [];
  if (!all.length) return null;
  const went = event.daysAttended?.length ? all.filter((d) => event.daysAttended.includes(d.date)) : all;
  const days = went.length ? went : all;

  const highs = days.map((d) => d.high).filter((v): v is number => typeof v === 'number');
  if (!highs.length) return null;
  const maxHigh = Math.max(...highs);
  const minHigh = Math.min(...highs);
  const maxF = cToF(maxHigh);
  const minF = cToF(minHigh);
  const tempLabel = minF !== maxF ? `${minF}–${maxF}°F` : `${maxF}°F`;

  const rainy = days.some((d) => (d.precipitation ?? 0) >= RAIN_MM || (d.code !== undefined && RAIN_CODES.has(d.code)));
  const hot = days.some((d) => d.high !== undefined && d.high >= HOT_C);
  const cold = days.every((d) => d.high !== undefined && d.high <= COLD_C);

  const kind: AgendaWeatherReadout['kind'] = rainy ? 'rain' : hot ? 'hot' : cold ? 'cold' : null;
  return { tempLabel, kind };
}

// High-signal badges for Agenda cards (weather and companions have dedicated chips, so omit them here).
const AGENDA_BADGE_PRIORITY: readonly BadgeId[] = [
  'marathon',
  'back_to_back',
  'reunion',
  'sunrise',
  'residency',
  'tour_multi_stop',
  'b2b',
  'regular',
  'first_festival',
  'first_city',
  'first_venue',
  'special_set',
  'weeknight',
];

const PRIORITY_INDEX = new Map(AGENDA_BADGE_PRIORITY.map((id, i) => [id, i]));

export function agendaHighlightBadges(badges: Badge[] | undefined, limit = 2): Badge[] {
  if (!badges?.length || limit <= 0) return [];
  return badges
    .filter((b) => PRIORITY_INDEX.has(b.id))
    .sort((a, b) => (PRIORITY_INDEX.get(a.id) ?? 99) - (PRIORITY_INDEX.get(b.id) ?? 99))
    .slice(0, limit);
}

export function agendaBadgeShortLabel(badge: Badge): string {
  if (badge.id === 'regular' && badge.count) return `Regular #${badge.count}`;
  if (badge.id === 'tour_multi_stop' && badge.count && badge.total) return `Stop ${badge.count}/${badge.total}`;
  return badge.label;
}
