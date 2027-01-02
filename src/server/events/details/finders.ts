import type { EditionWeekend, Fetcher, SourceType } from '../../lineup/types';
import { HttpError } from '../../lineup/http';
import { addDays, decodeEntities, domainOf, normalizeName } from '../../lineup/text';
import { braveWebSearch, eventWords, matchesEventRelevance } from '../../lineup/search';
import { MONTH_NAMES } from '../../lineup/months';
import { findDates } from '../parse';
import { matchingEvents, ticketmasterEvents, type TmEvent } from '../../lineup/adapters/ticketmaster';
import { setlistfmSearch } from '../../lineup/adapters/setlistfm';
import { CLASHFINDER_LIST_MEMO_MS, clashfinderAuthQuery, clashfinderEventList, matchEdition, type ClashfinderEventList } from '../../lineup/adapters/clashfinder';
import { cityLabel, cityPoint, eventsFromPage, metroRadiusMiles, withinRadius } from '../place';
import { candidateId } from '../backgroundCommit';
import { DetailCandidate, EventField, EventTypeHint, EVENT_FIELDS } from '../types';
import {
  DAY_MS,
  DetailFinder,
  DetailQuery,
  PAGE_READS_PER_SEARCH,
  WEEKEND_MENTION_RE,
  dayDiff,
  getQueryStats,
} from './diagnostics';

export function searchWindow(q: DetailQuery): { from: string; to: string } {
  if (!q.startDate && q.dateWindow) return q.dateWindow;
  if (!q.year && !q.startDate) return { from: '1950-01-01', to: '2100-12-31' };
  if (q.startDate && !(q.fullYearWindow && q.year)) return { from: addDays(q.startDate, -1), to: addDays(q.endDate ?? q.startDate, 1) };
  if (q.month && q.year) {
    const mm = String(q.month).padStart(2, '0');
    const last = new Date(Date.UTC(q.year, q.month, 0)).getUTCDate();
    return { from: `${q.year}-${mm}-01`, to: `${q.year}-${mm}-${last}` };
  }
  return { from: `${q.year}-01-01`, to: `${q.year}-12-31` };
}

// Without a year or an anchor date window, a web result must also name the place you gave, so an
// artist's other shows don't crowd out the one you went to.
function placeWords(q: DetailQuery): string[] {
  if (q.year || q.dateWindow) return [];
  return eventWords(q.venue ?? q.city?.split(',')[0] ?? '');
}

const inWindow = (date: string | undefined, w: { from: string; to: string }) => Boolean(date && date >= w.from && date <= w.to);

function candidate(
  sourceType: SourceType,
  sourceUrl: string,
  facts: Omit<DetailCandidate, 'id' | 'sources'>,
): DetailCandidate {
  const clean = Object.fromEntries(Object.entries(facts).filter(([, v]) => typeof v === 'string' && v.trim())) as Omit<
    DetailCandidate,
    'id' | 'sources'
  >;
  const fields = EVENT_FIELDS.filter((f) => clean[f]);
  const sources = [{ sourceType, sourceUrl, fields }];
  return { id: candidateId({ ...clean, sources }), ...clean, sources };
}

// Ticketmaster Discovery: listings for upcoming and recent events.
export const ticketmasterFinder: DetailFinder = {
  id: 'ticketmaster',
  enabled: () => Boolean(process.env.TICKETMASTER_API_KEY),
  async find(q, fetcher, now) {
    if (now) {
      const startYear = q.startDate ? Number(q.startDate.slice(0, 4)) : q.year;
      const endYear = q.endDate ? Number(q.endDate.slice(0, 4)) : startYear;
      if (startYear && Number.isFinite(startYear) && Math.max(startYear, endYear ?? startYear) < now.getUTCFullYear()) {
        return [];
      }
    }
    const w = searchWindow(q);
    const listed = await ticketmasterEvents(fetcher, { keyword: q.name, from: w.from, to: w.to });
    // A festival is listed once per day or ticket type: group by name and venue.
    const groups = new Map<string, TmEvent[]>();
    for (const e of matchingEvents(listed, q.name)) {
      const v = e._embedded?.venues?.[0];
      const key = `${normalizeName(e.name)}|${normalizeName(v?.name ?? '')}`;
      groups.set(key, [...(groups.get(key) ?? []), e]);
    }
    return [...groups.values()].map((events) => {
      const uniqueDates = [...new Set(events.map((e) => e.dates?.start?.localDate).filter((d): d is string => Boolean(d)))].sort();
      const runs: Array<{ start: string; end: string }> = [];
      for (const d of uniqueDates) {
        const last = runs[runs.length - 1];
        if (!last || dayDiff(last.end, d) >= 4) {
          runs.push({ start: d, end: d });
        } else {
          last.end = d;
        }
      }
      const hasReasonableRuns =
        runs.length >= 2 &&
        runs.length <= 9 &&
        runs.every((r, i) => i === 0 || dayDiff(runs[i - 1].end, r.start) <= 21);
      const weekends: EditionWeekend[] | undefined = hasReasonableRuns
        ? runs.map((r, i) => ({
            weekend: i + 1,
            startDate: r.start,
            ...(r.end !== r.start ? { endDate: r.end } : {}),
          }))
        : undefined;
      const startDate = runs[0]?.start;
      const lastEnd = runs[runs.length - 1]?.end;
      const explicitEnd = events.map((e) => e.dates?.end?.localDate).filter((d): d is string => Boolean(d)).sort().pop();
      const computedEnd = startDate && lastEnd && lastEnd !== startDate ? lastEnd : undefined;
      const endDate = computedEnd ?? (startDate && explicitEnd && explicitEnd > startDate ? explicitEnd : undefined);
      const v = events[0]._embedded?.venues?.[0];
      const url = events[0].url ?? `https://www.ticketmaster.com/event/${events[0].id}`;
      const names = [...new Set<string>(events.flatMap((e) => (e._embedded?.attractions ?? []).map((a) => String(a.name ?? '').trim())))];
      const classText = events
        .flatMap((e) => e.classifications ?? [])
        .flatMap((cl) => [cl.segment?.name, cl.genre?.name, cl.subGenre?.name, cl.type?.name, cl.subType?.name])
        .filter(Boolean)
        .join(' ');
      const eventTypeHints: EventTypeHint[] = [];
      if (/\bfestival\b/i.test(`${events[0].name} ${classText}`)) eventTypeHints.push('festival');
      else if (/\bclub\b|\bnightclub\b/i.test(classText)) eventTypeHints.push('club_night');
      const region = v?.state?.stateCode?.trim() || undefined;
      const c = candidate('ticketmaster', url, {
        name: events[0].name,
        startDate,
        endDate,
        venue: v?.name,
        city: cityLabel(v?.city?.name, v?.state?.stateCode, v?.country?.countryCode),
        region,
        country: v?.country?.name,
      });
      const performers = names.filter(Boolean).map((name) => ({ name, sourceType: 'ticketmaster' as const, sourceUrl: url }));
      return {
        ...c,
        ...(weekends ? { weekends } : {}),
        ...(performers.length ? { performers, billSize: performers.length } : {}),
        ...(eventTypeHints.length ? { eventTypeHints } : {}),
      };
    });
  },
};

// setlist.fm: past shows of an artist, for events named after the artist.
export const setlistfmFinder: DetailFinder = {
  id: 'setlistfm',
  enabled: () => Boolean(process.env.SETLISTFM_API_KEY),
  withoutYear: true,
  async find(q, fetcher) {
    const w = searchWindow(q);
    const wanted = normalizeName(q.name);
    // With a city typed, a show is kept when its venue is the one you typed, or its
    // city is the bare city you typed, or it is within the metro radius (a suburb).
    // Without a city, every show by the act in the window is kept, as before.
    const bareCity = q.city?.split(',')[0].trim();
    // A failed city lookup only turns off the radius rule; the venue and city rules still run.
    const target = bareCity ? await cityPoint(bareCity, undefined, fetcher).catch(() => null) : null;
    const radius = metroRadiusMiles();
    const typedVenue = q.venue ? normalizeName(q.venue) : '';
    const keep = (s: any): boolean => {
      if (!bareCity) return true;
      if (typedVenue && normalizeName(s.venue?.name ?? '') === typedVenue) return true;
      if (normalizeName(s.venue?.city?.name ?? '') === normalizeName(bareCity)) return true;
      const lat = Number(s.venue?.city?.coords?.lat);
      const lon = Number(s.venue?.city?.coords?.long);
      return Boolean(target && Number.isFinite(lat) && Number.isFinite(lon) && withinRadius(target, { lat, lon }, radius));
    };
    const toCandidate = (s: any): DetailCandidate => {
      const [d, m, y] = String(s.eventDate ?? '').split('-');
      const url = s.url ?? 'https://www.setlist.fm';
      const region = typeof s.venue?.city?.stateCode === 'string' && s.venue.city.stateCode.trim()
        ? s.venue.city.stateCode.trim()
        : undefined;
      const eventTypeHints: EventTypeHint[] = /\bfestival\b/i.test(`${s.tour?.name ?? ''} ${s.info ?? ''}`) ? ['festival'] : [];
      const tourName = typeof s.tour?.name === 'string' && s.tour.name.trim() ? s.tour.name.trim() : undefined;
      const c = candidate('setlistfm', url, {
        name: s.artist?.name,
        startDate: y ? `${y}-${m}-${d}` : undefined,
        venue: s.venue?.name,
        city: cityLabel(s.venue?.city?.name, s.venue?.city?.stateCode, s.venue?.city?.country?.code),
        region,
        country: s.venue?.city?.country?.name,
      });
      return {
        ...c,
        ...(tourName ? { tourName } : {}),
        performers: [{ name: String(s.artist.name), sourceType: 'setlistfm' as const, sourceUrl: url }],
        ...(eventTypeHints.length ? { eventTypeHints } : {}),
      };
    };
    const page = async (p: number): Promise<any[]> => {
      const params: Record<string, string> = { artistName: q.name, p: String(p) };
      if (q.startDate && !q.endDate) {
        const [y, m, d] = q.startDate.split('-');
        params.date = `${d}-${m}-${y}`;
      } else if (q.year) {
        params.year = String(q.year);
      }
      return (await setlistfmSearch(fetcher, params)).setlist ?? [];
    };
    const collect = (rows: any[]) =>
      rows
        .filter((s: any) => normalizeName(s.artist?.name ?? '') === wanted)
        .filter(keep)
        .map(toCandidate)
        .filter((c: DetailCandidate) => inWindow(c.startDate, w));
    const first = await page(1);
    const kept = collect(first);
    // setlist.fm returns 20 per page. A full page that kept nothing may hide the city's show on page 2.
    if (bareCity && kept.length === 0 && first.length === 20) return collect(await page(2));
    return kept;
  },
};

// Clashfinder: festival editions and their start dates. The list comes from the shared download
// (clashfinderEventList), reused for a day. A list Clashfinder refuses or fails to send gives no candidate; a list
// cut at the size cap is reported.
export const clashfinderFinder: DetailFinder = {
  id: 'clashfinder',
  enabled: () => clashfinderAuthQuery() !== null,
  async find(q, fetcher) {
    let entries: ClashfinderEventList;
    try {
      entries = await clashfinderEventList(fetcher, { maxAgeMs: CLASHFINDER_LIST_MEMO_MS });
    } catch (err) {
      if (err instanceof HttpError && err.status !== 200) return [];
      throw err;
    }
    const match = matchEdition(entries, q.name, q.year!, q.startDate);
    if (!match) return [];
    const billSize = typeof match.numActs === 'number' && match.numActs > 0 ? match.numActs : undefined;
    const eventTypeHints: EventTypeHint[] = billSize && billSize >= 8 ? ['festival', 'multi_stage'] : ['festival'];
    const c = candidate('clashfinder', `https://clashfinder.com/s/${match.slug}/`, { name: match.name, startDate: match.startDate });
    const enriched: DetailCandidate = {
      ...c,
      ...(billSize ? { billSize } : {}),
      eventTypeHints,
    };
    return !q.month && !q.startDate ? [enriched] : inWindow(enriched.startDate, searchWindow(q)) ? [enriched] : [];
  },
};

export function webQuery(q: DetailQuery): string {
  const when = q.startDate
    ? `${MONTH_NAMES[Number(q.startDate.slice(5, 7)) - 1]} ${Number(q.startDate.slice(8))} ${q.year}`
    : q.month && q.year
      ? `${MONTH_NAMES[q.month - 1]} ${q.year}`
      : q.year
        ? String(q.year)
        : undefined;
  // The bare city ("Los Angeles", not "Los Angeles, CA"), the same rule the setlist.fm finder uses.
  // Keep exact-phrase quotes for short names (1–3 words); omit quotes for 4+ word descriptions so pages
  // with inserted qualifiers or compound spellings ("afterparty") still match.
  // Deduplicate venue and city against q.name using space-padded token boundaries (never bare substring).
  const normNamePadded = ` ${normalizeName(q.name)} `;
  const containsTerm = (term?: string) => {
    const norm = term ? normalizeName(term) : '';
    return Boolean(norm && normNamePadded.includes(` ${norm} `));
  };
  const bareCity = q.city?.split(',')[0].trim();
  const dedupedVenue = q.venue && !containsTerm(q.venue) ? q.venue : undefined;
  const dedupedCity = bareCity && !containsTerm(bareCity) ? bareCity : undefined;
  const quotedName = eventWords(q.name).length < 4 ? `"${q.name}"` : q.name;
  return [quotedName, when, dedupedVenue, dedupedCity].filter(Boolean).join(' ');
}

const stripTags = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// Brave web search: the dates search results give for the event. A result
// counts only if its own title and description name every word of the event,
// and a date counts only if it is written there in full and falls in the
// window; the words it was read from are kept as the quote. Pages agreeing
// on a date merge into one candidate with several sources.
// The Brave results whose own title and description name every word of the
// event (and, without a year, the place you gave).
export async function braveResults(q: DetailQuery, fetcher: Fetcher, source = 'stage1_details'): Promise<Array<{ url: string; text: string }>> {
  const reply = await braveWebSearch(fetcher, webQuery(q), process.env.BRAVE_SEARCH_API_KEY!, source);
  if (reply.limited) throw new Error('Brave Search limit reached; look again later.');
  const results = reply.results;
  const place = placeWords(q);
  const stats = getQueryStats(q);
  const out: Array<{ url: string; text: string }> = [];
  for (const r of results) {
    if (!r.url) continue;
    if (stats) stats.rawCount += 1;
    const text = stripTags(`${r.title ?? ''}. ${r.description ?? ''}`);
    const norm = ` ${normalizeName(text)} `;
    if (matchesEventRelevance(norm, q.name, { artistName: q.artistName }) && place.every((word) => norm.includes(` ${word} `))) {
      if (stats) stats.afterRelevanceCount += 1;
      out.push({ url: r.url, text });
    } else if (stats) {
      stats.droppedCount += 1;
      if (stats.droppedSamples.length < 2) {
        stats.droppedSamples.push(`${domainOf(r.url)} | ${stripTags(r.title ?? '')}`.trim().slice(0, 60));
      }
    }
  }
  return out;
}

function braveWeekendsFromHits(
  text: string,
  hits: Array<{ startDate: string; endDate?: string; quote: string }>,
): EditionWeekend[] | undefined {
  if (hits.length < 2 || hits.length > 9) return undefined;
  const sorted = [...hits].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prevEnd = sorted[i - 1].endDate ?? sorted[i - 1].startDate;
    if (prevEnd >= sorted[i].startDate) return undefined;
    const gap = Math.round((Date.parse(`${sorted[i].startDate}T00:00:00Z`) - Date.parse(`${prevEnd}T00:00:00Z`)) / DAY_MS);
    if (gap < 4 || gap > 21) return undefined;
    gaps.push(gap);
  }
  const mentionsWeekend = WEEKEND_MENTION_RE.test(text);
  const twoOrThreeWeekendRuns =
    sorted.length >= 2 &&
    sorted.length <= 3 &&
    sorted.every((d) => dayDiff(d.startDate, d.endDate ?? d.startDate) <= 3) &&
    gaps.every((g) => g >= 4 && g <= 14);
  if (!mentionsWeekend && !twoOrThreeWeekendRuns) return undefined;
  return sorted.map((d, i) => ({
    weekend: i + 1,
    startDate: d.startDate,
    ...(d.endDate && d.endDate !== d.startDate ? { endDate: d.endDate } : {}),
  }));
}

export const braveFinder: DetailFinder = {
  id: 'discovered',
  enabled: () => Boolean(process.env.BRAVE_SEARCH_API_KEY),
  withoutYear: true,
  async find(q, fetcher) {
    const w = searchWindow(q);
    const out: DetailCandidate[] = [];
    let pageReads = 0;
    for (const r of await braveResults(q, fetcher)) {
      const text = r.text;
      const seen = new Set<string>();
      const hits: Array<{ startDate: string; endDate?: string; quote: string }> = [];
      for (const d of findDates(text)) {
        if (!inWindow(d.startDate, w) || seen.has(d.startDate)) continue;
        seen.add(d.startDate);
        hits.push(d);
      }
      // The snippet names the event but gives no full date, so read the page's own event data (JSON-LD).
      // At most one page a search (the page budget is shared with addPlaces: MAX_PLACE_PAGES), never AXS.
      if (!hits.length && pageReads < PAGE_READS_PER_SEARCH && w && !/(^|\.)axs\.com$/.test(domainOf(r.url))) {
        pageReads++;
        try {
          const res = await fetcher.get(r.url, { headers: { Accept: 'text/html' }, timeoutMs: 8000 });
          if (res.status === 200) {
            for (const e of eventsFromPage(res.body, q.name, w.from, w.to, { artistName: q.artistName, isAfterparty: q.isAfterparty })) {
              const c = candidate('discovered', r.url, { startDate: e.startDate });
              c.venue = e.venue;
              c.city = e.city;
              c.sources[0].quote = e.quote;
              c.sources[0].readBy = 'schema_ld';
              c.sources[0].fields = ['startDate', ...(e.venue ? ['venue'] : []), ...(e.city ? ['city'] : [])] as EventField[];
              out.push(c);
            }
          }
        } catch {
          // An unreachable page gives no date.
        }
      }
      const weekends = braveWeekendsFromHits(text, hits);
      const firstWeekendStart = weekends?.[0]?.startDate;
      for (const d of hits) {
        const c = candidate('discovered', r.url, { startDate: d.startDate, endDate: d.endDate });
        c.sources[0].quote = d.quote;
        if (weekends && d.startDate === firstWeekendStart) c.weekends = weekends;
        out.push(c);
      }
    }
    return out;
  },
};

export function defaultFinders(): DetailFinder[] {
  return [ticketmasterFinder, setlistfmFinder, clashfinderFinder, braveFinder];
}
