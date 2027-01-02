import type { EditionWeekend, Fetcher } from '../../lineup/types';
import { normalizeName } from '../../lineup/text';
import { placeFromPage } from '../place';
import { splitEventCity } from '../regions';
import { dedupeCandidateIds } from '../backgroundCommit';
import { rankDiscoveredUrls } from '../match';
import { DetailCandidate, EventField, EVENT_FIELDS, LoggedEvent } from '../types';
import {
  WEEKEND_MENTION_RE,
  WEEKEND_SUFFIX_STRIP_RE,
  WEEKEND_TOKEN_EXTRACT_RE,
  WEEKEND_TOKEN_STRIP_RE,
  dayDiff,
} from './diagnostics';

// Candidates on the same start date describe the same occurrence: combine
// them, keeping each source and the fields it gave.
export function mergeCandidates(all: DetailCandidate[]): DetailCandidate[] {
  const out: DetailCandidate[] = [];
  for (const c of all) {
    const same = c.startDate ? out.find((o) => o.startDate === c.startDate) : undefined;
    if (!same) {
      out.push({ ...c, sources: [...c.sources], ...(c.weekends?.length ? { weekends: [...c.weekends] } : {}) });
      continue;
    }
    for (const f of ['name', 'tourName', ...EVENT_FIELDS] as const) if (!same[f] && c[f]) same[f] = c[f];
    if (c.weekends?.length) same.weekends = [...c.weekends];
    same.sources.push(...c.sources);
    if (c.performers?.length) same.performers = [...(same.performers ?? []), ...c.performers];
    // Preserve chooseOnly only when every merged candidate is chooseOnly.
    if (!same.chooseOnly || !c.chooseOnly) delete same.chooseOnly;
    // Preserve origin only when every merged candidate shares the same origin.
    if (same.origin !== c.origin) delete same.origin;
  }
  return dedupeCandidateIds(out);
}

// Venue match: either name contains the other (after normalizing). Empty on either side is never a match.
export function venueMatches(typed: string | undefined, venue: string | undefined): boolean {
  if (!typed || !venue) return false;
  const a = normalizeName(typed);
  const b = normalizeName(venue);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

export function cityMatchesHint(typedCity?: string, candCity?: string): boolean {
  if (!typedCity || !candCity) return false;
  const bareA = normalizeName(typedCity.split(',')[0]);
  const bareB = normalizeName(candCity.split(',')[0]);
  if (!bareA || !bareB) return false;
  return bareA === bareB;
}

export const covers = (c: DetailCandidate, date: string) =>
  c.startDate === date || Boolean(c.startDate && c.endDate && c.startDate <= date && date <= c.endDate);

// Venue/city/date hint matches first, then more sources, then earlier date.
export function rankCandidates(
  cands: DetailCandidate[],
  typedVenue?: string,
  hints?: { city?: string; startDate?: string; dateWindow?: { from: string; to: string } },
): DetailCandidate[] {
  const dateScore = (c: DetailCandidate) => {
    if (!c.startDate) return 0;
    if (hints?.startDate && covers(c, hints.startDate)) return 2;
    if (hints?.dateWindow && c.startDate >= hints.dateWindow.from && c.startDate <= hints.dateWindow.to) return 1;
    return 0;
  };
  return [...cands].sort(
    (a, b) =>
      dateScore(b) - dateScore(a) ||
      Number(venueMatches(typedVenue, b.venue)) - Number(venueMatches(typedVenue, a.venue)) ||
      Number(cityMatchesHint(hints?.city, b.city)) - Number(cityMatchesHint(hints?.city, a.city)) ||
      b.sources.length - a.sources.length ||
      (a.startDate ?? '9999').localeCompare(b.startDate ?? '9999'),
  );
}

function baseEventWords(name?: string): string[] {
  if (!name) return [];
  const cleaned = name.replace(/\b(19|20)\d{2}\b/g, ' ').replace(WEEKEND_TOKEN_STRIP_RE, ' ');
  return normalizeName(cleaned).split(' ').filter(Boolean);
}

function compatibleEventNames(a?: string, b?: string, editionName?: string): boolean {
  if (a && b) {
    const wa = baseEventWords(a);
    const wb = baseEventWords(b);
    if (!wa.length || !wb.length) return false;
    if (wa.join(' ') === wb.join(' ')) return true;
    const setA = new Set(wa);
    const setB = new Set(wb);
    return wa.every((w) => setB.has(w)) || wb.every((w) => setA.has(w));
  }
  const single = a ?? b;
  if (!single || !editionName) return true;
  const ws = baseEventWords(single);
  const we = baseEventWords(editionName);
  if (!ws.length || !we.length) return true;
  const setS = new Set(ws);
  const setE = new Set(we);
  return ws.every((w) => setE.has(w)) || we.every((w) => setS.has(w));
}

function hasWeekendSignal(c: DetailCandidate): boolean {
  return WEEKEND_MENTION_RE.test(c.name ?? '') || c.sources.some((s) => WEEKEND_MENTION_RE.test(s.quote ?? ''));
}

function explicitWeekendIndex(c: DetailCandidate): number | undefined {
  const fromName = c.name?.match(WEEKEND_TOKEN_EXTRACT_RE);
  if (fromName) return Number(fromName[1] ?? fromName[2]);
  for (const s of c.sources) {
    const m = s.quote?.match(WEEKEND_TOKEN_EXTRACT_RE);
    if (m) return Number(m[1] ?? m[2]);
  }
  return undefined;
}

function shareSource(a: DetailCandidate, b: DetailCandidate): boolean {
  return a.sources.some((sa) =>
    b.sources.some(
      (sb) =>
        (Boolean(sa.sourceUrl) && sa.sourceUrl === sb.sourceUrl) ||
        (sa.sourceType !== 'discovered' && sa.sourceType === sb.sourceType),
    ),
  );
}

function mergeCandidateSources(sources: DetailCandidate['sources']): DetailCandidate['sources'] {
  const out: DetailCandidate['sources'] = [];
  for (const s of sources) {
    const existing = s.sourceUrl
      ? out.find((o) => o.sourceType === s.sourceType && o.sourceUrl === s.sourceUrl && o.readBy === s.readBy)
      : undefined;
    if (!existing) {
      out.push({ ...s, fields: [...s.fields] });
      continue;
    }
    for (const f of s.fields) if (!existing.fields.includes(f)) existing.fields.push(f);
    if (s.quote) {
      if (!existing.quote) existing.quote = s.quote;
      else if (!existing.quote.includes(s.quote)) existing.quote = `${existing.quote} … ${s.quote}`;
    }
  }
  return out;
}

function cleanGroupName(members: DetailCandidate[]): string | undefined {
  const primary = [...members].sort((a, b) => b.sources.length - a.sources.length)[0];
  const raw = primary?.name ?? members.find((m) => m.name)?.name;
  if (!raw) return undefined;
  const distinctNames = new Set(members.map((m) => m.name).filter(Boolean));
  if (distinctNames.size > 1) {
    const stripped = raw.replace(WEEKEND_SUFFIX_STRIP_RE, '').trim();
    if (stripped) return stripped;
  }
  return raw;
}

function mergeWeekendGroup(members: DetailCandidate[], weekends: EditionWeekend[]): DetailCandidate {
  const primary = [...members].sort((a, b) => b.sources.length - a.sources.length)[0];
  const sortedWeekends = [...weekends].sort((a, b) => a.weekend - b.weekend);
  const startDate = sortedWeekends.reduce((m, w) => (w.startDate < m ? w.startDate : m), sortedWeekends[0].startDate);
  const maxEnd = sortedWeekends.reduce((m, w) => {
    const end = w.endDate ?? w.startDate;
    return end > m ? end : m;
  }, startDate);
  const endDate = maxEnd !== startDate ? maxEnd : undefined;
  const name = cleanGroupName(members);
  const ordered = [primary, ...members.filter((m) => m !== primary)];
  const pick = (f: 'venue' | 'city' | 'region' | 'country') => ordered.find((m) => m[f])?.[f];
  const venue = pick('venue');
  const city = pick('city');
  const region = pick('region');
  const country = pick('country');
  const seenPerf = new Set<string>();
  const performers: NonNullable<DetailCandidate['performers']> = [];
  for (const m of ordered) {
    for (const p of m.performers ?? []) {
      const k = `${normalizeName(p.name)}|${p.sourceType}|${p.sourceUrl}`;
      if (seenPerf.has(k)) continue;
      seenPerf.add(k);
      performers.push(p);
    }
  }
  return {
    ...primary,
    ...(name ? { name } : {}),
    startDate,
    ...(endDate ? { endDate } : {}),
    weekends: sortedWeekends,
    ...(venue ? { venue } : {}),
    ...(city ? { city } : {}),
    ...(region ? { region } : {}),
    ...(country ? { country } : {}),
    ...(performers.length ? { performers } : {}),
    sources: mergeCandidateSources(ordered.flatMap((m) => m.sources)),
  };
}

// Groups separate weekend candidates belonging to the same multi-weekend edition
// into one candidate carrying `weekends` and the full date span.
export function groupWeekendCandidates(candidates: DetailCandidate[], eventName?: string): DetailCandidate[] {
  const used = new Set<number>();
  const out: DetailCandidate[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c.weekends || c.weekends.length < 2) continue;
    used.add(i);
    const members = [c];
    for (let j = 0; j < candidates.length; j++) {
      if (used.has(j)) continue;
      const other = candidates[j];
      if (other.weekends?.length || !other.startDate) continue;
      if (!c.weekends.some((w) => w.startDate === other.startDate)) continue;
      if (!compatibleEventNames(c.name, other.name, eventName)) continue;
      if (!shareSource(c, other) && !hasWeekendSignal(c) && !hasWeekendSignal(other)) continue;
      used.add(j);
      members.push(other);
    }
    out.push(mergeWeekendGroup(members, c.weekends));
  }

  const eligibleIndices = candidates
    .map((c, idx) => ({ c, idx }))
    .filter(({ c, idx }) => !used.has(idx) && Boolean(c.startDate) && dayDiff(c.startDate!, c.endDate ?? c.startDate!) <= 3)
    .sort((a, b) => a.c.startDate!.localeCompare(b.c.startDate!) || (a.c.endDate ?? a.c.startDate!).localeCompare(b.c.endDate ?? b.c.startDate!))
    .map(({ idx }) => idx);

  for (const headIdx of eligibleIndices) {
    if (used.has(headIdx)) continue;
    const head = candidates[headIdx];
    const chain = [headIdx];
    let prevEnd = head.endDate ?? head.startDate!;
    for (const idx of eligibleIndices) {
      if (idx === headIdx || used.has(idx)) continue;
      if (chain.length >= 9) break;
      const curr = candidates[idx];
      if (!compatibleEventNames(head.name, curr.name, eventName)) continue;
      if (prevEnd >= curr.startDate!) continue;
      const gap = dayDiff(prevEnd, curr.startDate!);
      if (gap < 4 || gap > 21) continue;
      if (!shareSource(head, curr) && !hasWeekendSignal(head) && !hasWeekendSignal(curr)) continue;
      chain.push(idx);
      prevEnd = curr.endDate ?? curr.startDate!;
    }
    if (chain.length < 2) continue;
    const members = chain.map((idx) => candidates[idx]);
    const validGroup = members.some((m) => hasWeekendSignal(m)) || members.every((m, k) => k === 0 || shareSource(members[0], m));
    if (!validGroup) continue;
    for (const idx of chain) used.add(idx);

    const explicitNums = members.map((m) => explicitWeekendIndex(m));
    const definedExplicit = explicitNums.filter((n): n is number => n !== undefined);
    const hasCollision = new Set(definedExplicit).size !== definedExplicit.length;
    const usedNums = new Set<number>(hasCollision ? [] : definedExplicit);
    let nextSeq = 1;
    const weekends: EditionWeekend[] = members.map((m, k) => {
      let wNum: number;
      if (!hasCollision && explicitNums[k] !== undefined) {
        wNum = explicitNums[k]!;
      } else {
        while (usedNums.has(nextSeq)) nextSeq++;
        wNum = nextSeq++;
        usedNums.add(wNum);
      }
      return {
        weekend: wNum,
        startDate: m.startDate!,
        ...(m.endDate && m.endDate !== m.startDate ? { endDate: m.endDate } : {}),
      };
    });
    out.push(mergeWeekendGroup(members, weekends));
  }

  for (let i = 0; i < candidates.length; i++) {
    if (!used.has(i)) out.push(candidates[i]);
  }
  return dedupeCandidateIds(out);
}

const MAX_PLACE_PAGES = 2; // 1 page for the Brave finder plus 2 for addPlaces keeps the shared total at 3

// Search results give a date but rarely a place. For candidates without a
// venue or city, read the event markup on the pages that gave their date
// (placeFromPage), a few pages at most. A page that answers adds its own
// source with the venue and city as the quote.
export interface AddPlacesStats {
  pagesFetched: number;
  resolvedFields: number;
  dedupedHosts: number;
  skippedHydrated: number;
}

export async function addPlaces(
  candidates: DetailCandidate[],
  eventName: string,
  fetcher: Fetcher,
  opts?: {
    artistName?: string;
    isAfterparty?: boolean;
    skipUrls?: Iterable<string>;
    refusedHosts?: Iterable<string>;
  },
): Promise<AddPlacesStats> {
  let budget = MAX_PLACE_PAGES;
  const stats: AddPlacesStats = { pagesFetched: 0, resolvedFields: 0, dedupedHosts: 0, skippedHydrated: 0 };
  const skipSet = new Set(opts?.skipUrls ?? []);
  for (const c of candidates) {
    if ((c.venue && c.city) || !c.startDate) continue;
    const rawItems = c.sources
      .filter((s) => s.sourceType === 'discovered' && s.sourceUrl)
      .map((s) => ({ url: s.sourceUrl!, description: s.quote }));
    const ranked = rankDiscoveredUrls(rawItems, {
      eventName,
      isAfterparty: opts?.isAfterparty,
      skipUrls: skipSet,
      refusedHosts: opts?.refusedHosts,
      maxPerRootDomain: 1,
    });
    stats.dedupedHosts += ranked.dedupedHosts;
    stats.skippedHydrated += ranked.skippedCount;
    for (const url of ranked.urls) {
      if (budget <= 0) return stats;
      budget--;
      stats.pagesFetched += 1;
      try {
        const res = await fetcher.get(url, { headers: { Accept: 'text/html' }, timeoutMs: 8000 });
        if (res.status !== 200) continue;
        const place = placeFromPage(res.body, eventName, c.startDate, c.endDate, {
          artistName: opts?.artistName,
          isAfterparty: opts?.isAfterparty,
        });
        if (!place) continue;
        const fields = (['venue', 'city', 'country'] as const).filter((f) => place[f] && !c[f]);
        if (!fields.length) continue;
        for (const f of fields) c[f] = place[f];
        stats.resolvedFields += fields.length;
        c.sources.push({ sourceType: 'discovered', sourceUrl: url, fields: [...fields], quote: place.quote, readBy: 'schema_ld' });
        break;
      } catch {
        // An unreachable page just gives no place.
      }
    }
  }
  return stats;
}

// "Your metro": a candidate is outside it only when you typed a city, the candidate names a different
// bare city, and it did not come from setlist.fm (which already keeps only shows in the metro). Unknown places count as inside.
export function inYourMetro(c: DetailCandidate, typedCity?: string): boolean {
  const typedBare = typedCity?.split(',')[0].trim() ?? '';
  if (!typedBare) return true;
  const candBare = c.city?.split(',')[0].trim() ?? '';
  if (!candBare) return true;
  if (normalizeName(candBare) === normalizeName(typedBare)) return true;
  return c.sources.some((s) => s.sourceType === 'setlistfm');
}

// Same-artist guardrail: when the candidates in your window in your metro area name two or more different venues,
// none is applied on its own unless exactly one matches your typed venue. Shows that agree on the venue
// (two nights at one theatre) cannot fill a wrong place, so they keep the usual rule.
export function crowdedMetro(cands: DetailCandidate[], typedCity?: string): DetailCandidate[] {
  const local = cands.filter((c) => inYourMetro(c, typedCity));
  const venues: string[] = [];
  for (const c of local) if (c.venue && normalizeName(c.venue) && !venues.some((v) => venueMatches(v, c.venue))) venues.push(c.venue);
  return venues.length >= 2 ? local : [];
}

// cands are already ranked.
export function autoPick(cands: DetailCandidate[], date: string, typedVenue?: string, typedCity?: string): DetailCandidate | undefined {
  const hits = cands.filter((c) => covers(c, date));
  const local = crowdedMetro(cands, typedCity);
  if (local.length) {
    const atVenue = local.filter((c) => venueMatches(typedVenue, c.venue));
    return atVenue.length === 1 && covers(atVenue[0], date) ? atVenue[0] : undefined;
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1 && hits[0].sources.length > hits[1].sources.length) return hits[0];
  return undefined;
}

// "Did you mean?": a score computed in code from a candidate's date coverage, venue match, city match and sources.
// Higher is closer to what you typed.
export interface CandidateQuery {
  startDate?: string;
  month?: number;
  year?: number;
  venue?: string;
  city?: string;
}

const bareCityNorm = (city?: string) => normalizeName(city?.split(',')[0].trim() ?? '');

export function candidateScore(c: DetailCandidate, q: CandidateQuery): number {
  const qYear = q.startDate ? Number(q.startDate.slice(0, 4)) : q.year;
  const qMonth = q.startDate ? Number(q.startDate.slice(5, 7)) : q.month;
  let date = 0;
  if (q.startDate && covers(c, q.startDate)) date = 3;
  else if (c.startDate && qYear && qMonth && c.startDate.startsWith(`${qYear}-${String(qMonth).padStart(2, '0')}`)) date = 2;
  else if (c.startDate && qYear && c.startDate.startsWith(String(qYear))) date = 1;
  const venue = venueMatches(q.venue, c.venue) ? 3 : 0;
  const cityBare = bareCityNorm(q.city);
  const city = q.city && c.city && cityBare && cityBare === bareCityNorm(c.city) ? 2 : 0;
  return date + venue + city + Math.min(3, c.sources.length);
}

// "Did you mean?": other candidates that score at least half of the best one's and differ from it in date,
// venue or city (a value the candidate has and the best lacks or does not share). At most 2, best score first.
export function nearMatches(best: DetailCandidate, cands: DetailCandidate[], q: CandidateQuery): DetailCandidate[] {
  const bestScore = candidateScore(best, q);
  const norm = (s?: string) => (s ? normalizeName(s) : '');
  const differs = (c: DetailCandidate) =>
    Boolean(c.startDate && c.startDate !== best.startDate) ||
    Boolean(c.venue && norm(c.venue) !== norm(best.venue)) ||
    Boolean(c.city && bareCityNorm(c.city) !== bareCityNorm(best.city));
  return cands
    .filter((c) => c.id !== best.id)
    .map((c) => ({ c, score: candidateScore(c, q) }))
    .filter(({ c, score }) => score >= 0.5 * bestScore && differs(c))
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ c }) => c);
}

// Applies a candidate's fields to an event. Only empty fields are filled
// unless you picked the candidate yourself. The name is always yours.
export function applyCandidate(event: LoggedEvent, c: DetailCandidate, picked: boolean, only?: EventField[]): LoggedEvent {
  const next: LoggedEvent = { ...event, sources: { ...event.sources } };
  for (const field of only ?? EVENT_FIELDS) {
    const value = c[field];
    if (!value || (!picked && next[field])) continue;
    const src = c.sources.find((s) => s.fields.includes(field));
    next[field] = value;
    next.sources[field] = { sourceType: src?.sourceType ?? 'user', sourceUrl: src?.sourceUrl };
  }
  // A full date was confirmed, so the year and month hints follow it.
  if (next.startDate) {
    next.year = Number(next.startDate.slice(0, 4));
    next.month = undefined;
  }
  // Sources write "Las Vegas, NV"; a city taken from one brings its state.
  return next.city !== event.city ? splitEventCity(next, picked) : next;
}

// The free finders leave a gap when, without a full date, none of their candidates gives a date (or an explicit
// city/venue/dateWindow hint goes unmatched by all returned stops), or, with a full date, a field you left empty
// (venue or city) is answered by none of them. Unhinted bare-artist stubs keep Brave suppressed when structured
// tour stops exist.
export function leavesGap(
  event: LoggedEvent,
  found: DetailCandidate[],
  hints?: { city?: string; venue?: string; startDate?: string; dateWindow?: { from: string; to: string } },
): boolean {
  if (!event.startDate) {
    if (!found.some((c) => c.startDate)) return true;
    const explicitVenue = hints?.venue ?? event.venue;
    const explicitCity = hints?.city ?? event.city;
    const explicitWindow = hints?.dateWindow;
    if (explicitVenue || explicitCity || explicitWindow) {
      const anyMatch = found.some((c) => {
        if (explicitVenue && !venueMatches(explicitVenue, c.venue)) return false;
        if (explicitCity && !cityMatchesHint(explicitCity, c.city)) return false;
        if (explicitWindow && !(c.startDate && c.startDate >= explicitWindow.from && c.startDate <= explicitWindow.to)) return false;
        return true;
      });
      if (!anyMatch) return true;
    }
    return false;
  }
  return (!event.venue && !found.some((c) => c.venue)) || (!event.city && !found.some((c) => c.city));
}
