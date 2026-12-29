import type { LoggedEvent } from '../server/events/types';
import { eventScale } from '../server/events/scale';
import { isSideEventFormat } from '../shared/formats';
import { tourStopLabel, type NightLike } from '../server/tours/nightName';
import { artistsOf, eventYear } from './format';

// Series: the festival or tour an event is one edition of ("EDC Las Vegas"),
// named by you. An event in a series shows as "<series> <year>", with the
// event's own city added when the series name does not already say it
// ("EDC" in Las Vegas shows as "EDC Las Vegas 2024"), so its editions read
// the same way however each one was typed or imported. The
// name you typed stays on the event and is still what a lineup lookup reads.
// Offers come only from your own event names; nothing is linked without a tap.

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

// The words that change from one edition to the next: a year ("2024", "'24"),
// and a weekend, day or night number. What is left names the series. A year
// right after "the" is part of a name (The 1975), as in parse.ts.
const EDITION_WORDS = /(?<!\bthe\s)\b(?:19|20)\d{2}\b|['\u2019`]\d{2}\b|\b(?:weekend|wknd|day|night)\s*\d{1,2}\b|\bw\d{1,2}\b/gi;

export function seriesBase(name: string): string {
  return name
    .replace(EDITION_WORDS, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:|,·/]+|[\s\-–—:|,·/]+$/g, '')
    .trim();
}

export const seriesKey = (name: string) =>
  fold(name)
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// The town of a stored city: "Las Vegas" from "Las Vegas, NV".
export const townOf = (city?: string) => city?.split(',')[0].trim() || undefined;

// A series name with the town added, unless the name already says it.
export function withPlace(name: string, city?: string): string {
  const town = townOf(city);
  if (!town || ` ${seriesKey(name)} `.includes(` ${seriesKey(town)} `)) return name;
  return `${name} ${town}`;
}

// Strips a redundant leading prefix from a qualifier (e.g. "Martin Garrix Americas Tour" with lead "Martin Garrix" -> "Americas Tour").
export function stripRedundantLead(qualifier: string, lead: string): string {
  const q = qualifier.trim();
  const l = lead.trim();
  if (!q || !l) return q;
  const qk = seriesKey(q);
  const lk = seriesKey(l);
  if (!lk || qk === lk) return '';
  if (!qk.startsWith(`${lk} `)) return q;
  // Walk raw characters until the prefix's normalized key matches `lk`.
  let end = 0;
  for (let i = 1; i <= q.length; i++) {
    if (seriesKey(q.slice(0, i)) === lk) {
      end = i;
      break;
    }
  }
  const rest = q.slice(end).replace(/^[\s:\-–—|·/]+/, '').trim();
  return rest || q;
}

// The shown name of a shared series, built from what each level holds: the
// brand and the words that set this series apart inside it. A festival reads
// "Dreamstate SoCal", a tour "Andrew Bayer: Duality Tour", and a series with no
// qualifier is the brand alone. Without a brand (a tour whose artist is not
// known) the qualifier stands alone, and a series with neither keeps its name.
export function seriesDisplayName(s: { name: string; brand?: string; qualifier?: string; kind?: 'festival' | 'tour'; artistKeys?: string[] }): string {
  const brand = s.brand?.trim();
  const rawQualifier = s.qualifier?.trim();
  if (!brand) {
    if (s.artistKeys?.length && s.name?.trim()) return s.name.trim();
    return rawQualifier || s.name;
  }
  if (!rawQualifier) return brand;
  const qualifier = stripRedundantLead(rawQualifier, brand);
  if (!qualifier) return brand;
  return s.kind === 'tour' ? `${brand}: ${qualifier}` : `${brand} ${qualifier}`;
}

// The shared series name a linked event shows: its edition's series, built
// from brand and qualifier. Undefined when the edition has no series.
export function sharedSeriesName(
  edition: { seriesSlug?: string; seriesName?: string; seriesBrand?: string; seriesQualifier?: string; seriesKind?: 'festival' | 'tour'; seriesArtistKeys?: string[] } | null | undefined,
): string | undefined {
  const name = edition?.seriesSlug ? edition.seriesName?.trim() : undefined;
  if (!edition || !name) return undefined;
  return seriesDisplayName({ name, brand: edition.seriesBrand, qualifier: edition.seriesQualifier, kind: edition.seriesKind, artistKeys: edition.seriesArtistKeys }) || undefined;
}

// The shown title of a shared edition: its series' name, the year unless it is
// a tour stop, the night's own subtitle, and the weekend when one is picked
// ("Coachella 2024 · Weekend 1", "A State of Trance Los Angeles 2025 · 1000").
// An edition with no series keeps its captured name, which stays stored either
// way because stage 2 and matching read it.
export function editionTitle(
  e: {
    id?: string;
    name: string;
    year: number;
    subtitle?: string;
    city?: string;
    venue?: string;
    startDate?: string;
    format?: string | null;
    cancelled?: boolean | null;
    seriesSlug?: string;
    seriesName?: string;
    seriesBrand?: string;
    seriesQualifier?: string;
    seriesKind?: 'festival' | 'tour';
    seriesArtistKeys?: string[];
  },
  weekend?: number,
  siblings?: readonly NightLike[],
): string {
  const series = e.seriesSlug && e.seriesName
    ? seriesDisplayName({
        name: e.seriesName,
        brand: e.seriesBrand,
        qualifier: e.seriesQualifier,
        kind: e.seriesKind,
        artistKeys: e.seriesArtistKeys,
      })
    : undefined;
  const sub = e.subtitle?.trim();
  if (series && e.seriesKind === 'tour') {
    const stop = tourStopLabel(
      { id: e.id, city: e.city, venue: e.venue, startDate: e.startDate, format: e.format, cancelled: e.cancelled },
      siblings,
    );
    let head = stop ? `${series} – ${stop}` : series;
    if (sub && !seriesKey(head).includes(seriesKey(sub))) head = `${head} · ${sub}`;
    return weekend ? `${head} · Weekend ${weekend}` : head;
  }
  if (series && e.seriesKind === 'festival' && isSideEventFormat(e.format)) {
    const base = `${series} ${e.year}`;
    const head = sub ? `${base} – ${sub}` : base;
    return weekend ? `${head} · Weekend ${weekend}` : head;
  }
  const parts = [series ? `${series} ${e.year}` : e.name];
  if (sub) parts.push(sub);
  if (weekend) parts.push(`Weekend ${weekend}`);
  return parts.join(' · ');
}

// What the app shows as the event's name: "EDC Las Vegas 2024" in a series
// (the town from the event's city when the series name lacks it), and
// "Coachella 2024 · Weekend 1" when you picked the weekend. Outside a series,
// an event that is not a festival with one or two main acts you saw (not
// billed as support) shows them first: "Gryffin - Alive Tour", "Above &
// Beyond, Seven Lions - Pier Party", or "Sasha b2b John Digweed - Pier Party"
// when the two played B2B, unless the name already says one of them.
// Otherwise the name as you typed it. The name itself never changes and is
// what a lineup lookup reads.
export function eventTitle(e: LoggedEvent): string {
  const { artists, name } = eventTitleParts(e);
  return artists ? `${artists} - ${name}` : name;
}

// The same title in its two parts, so a view can set the acts apart from the
// event's name: { artists: "Gryffin", name: "Alive Tour" }. Without acts in
// front, the whole title is `name`.
export function eventTitleParts(e: LoggedEvent): { artists?: string; name: string } {
  if (e.series) {
    // A shared series name already says its place when it needs one, so only your own wording gets the town.
    const shared = e.seriesKind !== undefined && !('series' in (e.overrides ?? {}));
    const isSharedTour = shared && e.seriesKind === 'concert';
    const isSideEvent = isSideEventFormat(e.editionFormat);
    const sub = e.editionSubtitle?.trim();
    // Deduplicate redundant "<Lead>: <Lead> <Tour>" wording if stored on an older series name.
    let name = shared ? e.series : withPlace(e.series, e.city);
    if (isSharedTour && e.seriesBrand && e.seriesQualifier) {
      name = seriesDisplayName({ name: e.series, brand: e.seriesBrand, qualifier: e.seriesQualifier, kind: 'tour' });
    }
    if (isSharedTour) {
      const stop = e.tourStop?.trim() || (isSideEvent && sub ? sub : townOf(e.city));
      let title = name;
      if (stop && !seriesKey(name).endsWith(seriesKey(stop))) title = `${name} – ${stop}`;
      if (sub && !seriesKey(title).includes(seriesKey(sub))) title = `${title} · ${sub}`;
      return { name: e.weekend ? `${title} · Weekend ${e.weekend}` : title };
    }
    // Festivals and personal series keep the trailing year.
    const year = eventYear(e);
    let title = year ? `${name} ${year}` : name;
    if (isSideEvent) {
      if (sub) {
        title = `${title} – ${sub}`;
      } else if (e.name?.trim() && seriesKey(e.name) !== seriesKey(name) && seriesKey(e.name) !== seriesKey(title)) {
        title = `${title} – ${e.name.trim()}`;
      }
    } else if (sub && !seriesKey(title).includes(seriesKey(sub))) {
      title = `${title} · ${sub}`;
    }
    return { name: e.weekend ? `${title} · Weekend ${e.weekend}` : title };
  }
  const isFestival =
    eventScale(e).kind === 'festival' ||
    e.editionFormat === 'festival' ||
    e.editionFormat === 'camping_festival';
  if (isFestival) return { name: e.name };
  const main = artistsOf(e.seen);
  if (!main.length) {
    // Stage-1-only standalone concert with structural edition.artistKeys (non-festival, non-brand):
    // surface the canonical headliner(s) in front of the event title unless the title already names them.
    if (!e.seriesBrand && e.editionArtistKeys?.length && e.editionArtistKeys.length <= 2) {
      const name = ` ${seriesKey(e.name)} `;
      if (e.editionArtistKeys.some((k) => name.includes(` ${seriesKey(k)} `))) return { name: e.name };
      const labels = e.editionArtistKeys.map((k) =>
        k.replace(/(^|\s)(\S)/g, (_, sp: string, ch: string) => `${sp}${ch.toUpperCase()}`),
      );
      return { artists: labels.join(', '), name: e.name };
    }
    return { name: e.name };
  }
  if (main.length > 2) return { name: e.name };
  const name = ` ${seriesKey(e.name)} `;
  if (main.some((a) => name.includes(` ${seriesKey(a.name)} `))) return { name: e.name };
  const b2b = main.length === 2 && !!main[0].b2b?.includes(main[1].key);
  return { artists: main.map((a) => a.name).join(b2b ? ' b2b ' : ', '), name: e.name };
}

// The weekend your own name for the event gives ("Weekend 2", "W1", "Wknd 1"),
// offered when you link it; never stored without your tap.
export function weekendFromName(name: string): number | undefined {
  const m = name.match(/\b(?:weekend|wknd)\s*(\d)\b|\bw(\d)\b/i);
  const n = m ? Number(m[1] ?? m[2]) : NaN;
  return n >= 1 && n <= 9 ? n : undefined;
}

export interface SeriesGroup {
  name: string;
  events: LoggedEvent[]; // oldest first
}

const byDate = (a: LoggedEvent, b: LoggedEvent) =>
  (a.startDate ?? String(a.year ?? '9999')).localeCompare(b.startDate ?? String(b.year ?? '9999'));

// Your series, most editions first.
export function seriesList(events: LoggedEvent[]): SeriesGroup[] {
  const groups = new Map<string, LoggedEvent[]>();
  for (const e of events) if (e.series && !isSideEventFormat(e.editionFormat)) groups.set(e.series, [...(groups.get(e.series) ?? []), e]);
  return [...groups.entries()]
    .map(([name, list]) => ({ name, events: list.sort(byDate) }))
    .sort((a, b) => b.events.length - a.events.length || a.name.localeCompare(b.name));
}

function mostUsed(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0];
}

export interface SeriesSuggestion {
  key: string;
  name: string; // a series you already use with this name, else your most used spelling
  events: LoggedEvent[]; // oldest first
  linked: number; // how many are in that series already
}

// Events whose names are the same once the year is taken out, in the same
// city, and that are not all in one series yet. The name offered carries the
// town ("EDC Las Vegas"), so the same festival in two cities is two series.
// An event with no city joins the one city its name is known in, if just one.
export function seriesSuggestions(events: LoggedEvent[]): SeriesSuggestion[] {
  const townsByBase = new Map<string, Set<string>>();
  for (const e of events) {
    const base = seriesKey(seriesBase(e.name));
    const town = townOf(e.city);
    if (base && town) townsByBase.set(base, (townsByBase.get(base) ?? new Set()).add(town));
  }
  // The city an event is grouped by: its own, or the only one its name has.
  const placeOf = (e: LoggedEvent) => {
    if (e.city) return e.city;
    const towns = townsByBase.get(seriesKey(seriesBase(e.name)));
    return towns?.size === 1 ? [...towns][0] : undefined;
  };
  const byKey = new Map<string, LoggedEvent[]>();
  const add = (key: string, e: LoggedEvent) => {
    if (!key) return;
    const list = byKey.get(key) ?? [];
    if (!list.includes(e)) byKey.set(key, [...list, e]);
  };
  const keyOf = (name: string, e: LoggedEvent) => seriesKey(withPlace(name, placeOf(e)));
  for (const e of events) {
    const base = seriesBase(e.name);
    if (base) add(keyOf(base, e), e);
    if (e.series) add(keyOf(e.series, e), e);
  }
  const out: SeriesSuggestion[] = [];
  for (const [key, list] of byKey) {
    const series = list.flatMap((e) => (e.series && keyOf(e.series, e) === key ? [e.series] : []));
    const name = series.length
      ? mostUsed(series)
      : mostUsed(list.flatMap((e) => (seriesBase(e.name) ? [withPlace(seriesBase(e.name), placeOf(e))] : [])));
    const linked = list.filter((e) => e.series === name).length;
    if (list.length < 2 || linked === list.length) continue;
    out.push({ key, name, events: [...list].sort(byDate), linked });
  }
  return out.sort((a, b) => b.events.length - a.events.length || a.name.localeCompare(b.name));
}

// Series names to offer on one event: the shared series of its edition first,
// then yours that its name starts with or contains, then the name with its
// year taken out.
export function seriesOffers(event: LoggedEvent, events: LoggedEvent[], shared?: string): string[] {
  const name = ` ${seriesKey(event.name)} `;
  const yours = seriesList(events)
    .map((g) => g.name)
    .filter((s) => name.includes(` ${seriesKey(s)} `));
  const base = seriesBase(event.name) && withPlace(seriesBase(event.name), event.city);
  return [...new Set([...(shared ? [shared] : []), ...yours, ...(base ? [base] : []), ...seriesList(events).map((g) => g.name)])].filter(
    (s) => s !== event.series,
  );
}
