import { addDays, normalizeName } from '../lineup/text';
import type { LoggedEvent } from './types';

// Minimal store surface needed for local blurb decomposition and same-night anchor inference.
// Every method is optional so tests and callers without a store degrade cleanly.
export interface BlurbStore {
  resolveArtistKey?(normalized: string): Promise<string | null>;
  getArtist?(key: string): Promise<{ key: string; name: string } | null>;
  findVenuesByAliases?(
    aliasesNormalized: string[],
  ): Promise<Map<string, { id: string; name: string; city?: string; region?: string }>>;
  listVenuesByAliases?(
    aliasesNormalized: string[],
  ): Promise<Map<string, Array<{ id: string; name: string; city?: string; region?: string }>>>;
  listEventSummaries?(): Promise<
    Array<
      Pick<LoggedEvent, 'id' | 'name' | 'year' | 'startDate' | 'endDate' | 'venue' | 'city' | 'region'> & {
        seen?: LoggedEvent['seen'];
      }
    >
  >;
  listEvents?(): Promise<LoggedEvent[]>;
  listEditionsByVenueIds?(
    venueIds: string[],
  ): Promise<Array<{ id: string; name: string; year: number; startDate?: string; venue?: string; venueId: string }>>;
  listEditionsByArtistKey?(
    artistKey: string,
  ): Promise<Array<{ id: string; name: string; year: number; startDate?: string; venue?: string }>>;
}

export interface DecomposedBlurb {
  artistKey?: string;
  artistName?: string;
  venueHint?: string;
  venueId?: string;
  venueIds: string[];
  venueCity?: string;
  venueRegion?: string;
  year?: number;
  dateWindow?: { from: string; to: string };
  qualifier?: string;
  isAfterparty: boolean;
  artistLookupsUsed: number;
  anchorSource: 'user_event' | 'edition' | 'none';
  anchorEventId?: string;
  anchorEditionId?: string;
  anchorDate?: string;
  anchorCity?: string;
  anchorRegion?: string;
}

const QUALIFIER_RE = /\b(after\s*party|afterparty|pre\s*party|preparty)\b/i;
const FULL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_RE = /\b((?:19|20)\d{2})\b/;

const EVENT_NOISE = new Set(['official', 'live', 'tour', 'presents', 'show', 'concert', 'night', 'day', 'at', 'the', 'in']);

function candidateVenuePhrases(tokens: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const maxSpan = Math.min(4, tokens.length);
  for (let len = maxSpan; len >= 1; len--) {
    for (let i = 0; i + len <= tokens.length; i++) {
      const phrase = normalizeName(tokens.slice(i, i + len).join(' '));
      if (!phrase || phrase.length < 3 || EVENT_NOISE.has(phrase)) continue;
      if (!seen.has(phrase)) {
        seen.add(phrase);
        out.push(phrase);
      }
    }
  }
  return out;
}

function venueMatchesHint(candidateVenue: string | undefined, hint: string | undefined, hintAlias?: string): boolean {
  if (!candidateVenue || (!hint && !hintAlias)) return false;
  const v = normalizeName(candidateVenue);
  if (!v) return false;
  const h = hint ? normalizeName(hint) : '';
  const a = hintAlias ? normalizeName(hintAlias) : '';
  return Boolean(
    (h && (v === h || v.includes(h) || h.includes(v))) ||
      (a && (v === a || v.includes(a) || a.includes(v))),
  );
}

// Local blurb decomposer: turns informal capture/search text (e.g. "seven lions red rocks after party")
// into structured search hints using canonical_artists/artist_aliases, canonical_venues, and (for
// afterparties/preparties) same-night anchor inference from logged_events / event_editions.
// IMPORTANT: Never copies an anchor's venue onto the afterparty itself — only date (±1 day) and metro.
export async function decomposeBlurb(
  input: {
    name: string;
    year?: number;
    startDate?: string;
    endDate?: string;
    venue?: string;
    city?: string;
    eventId?: string;
  },
  store?: BlurbStore,
): Promise<DecomposedBlurb> {
  const rawName = (input.name ?? '').trim();
  const qMatch = rawName.match(QUALIFIER_RE);
  const isAfterparty = Boolean(qMatch);
  const qualifier = qMatch ? qMatch[1].replace(/\s+/g, ' ').toLowerCase() : undefined;

  const yearFromText = rawName.match(YEAR_RE)?.[1];
  const year =
    input.year ??
    (input.startDate && FULL_DATE_RE.test(input.startDate) ? Number(input.startDate.slice(0, 4)) : undefined) ??
    (yearFromText ? Number(yearFromText) : undefined);

  const out: DecomposedBlurb = {
    isAfterparty,
    venueIds: [],
    artistLookupsUsed: 0,
    anchorSource: 'none',
    ...(qualifier ? { qualifier } : {}),
    ...(year ? { year } : {}),
  };

  if (!rawName || !store) return out;

  const cleaned = rawName
    .replace(QUALIFIER_RE, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (!tokens.length) return out;

  // 1. Targeted leading-prefix artist lookup (at most 3 subrequests via resolveArtistKey).
  let consumed = 0;
  if (typeof store.resolveArtistKey === 'function') {
    const maxPrefix = Math.min(3, tokens.length);
    for (let len = maxPrefix; len >= 1; len--) {
      const prefix = tokens.slice(0, len).join(' ');
      const norm = normalizeName(prefix);
      if (!norm) continue;
      out.artistLookupsUsed += 1;
      const key = await store.resolveArtistKey(norm);
      if (key) {
        out.artistKey = key;
        const artist = typeof store.getArtist === 'function' ? await store.getArtist(key) : null;
        out.artistName = artist?.name?.trim() || prefix;
        consumed = len;
        break;
      }
    }
  }

  // 2. Single batched venue-alias lookup on remaining tokens (or all tokens if no artist matched).
  // Prefers listVenuesByAliases so duplicate canonical_venues rows all fan out into anchor inference.
  const remaining = tokens.slice(consumed);
  let matchedVenueAlias: string | undefined;
  const phrases = candidateVenuePhrases(remaining.length ? remaining : tokens);
  if (phrases.length) {
    let groupedHits: Map<string, Array<{ id: string; name: string; city?: string; region?: string }>> | undefined;
    if (typeof store.listVenuesByAliases === 'function') {
      groupedHits = await store.listVenuesByAliases(phrases);
    } else if (typeof store.findVenuesByAliases === 'function') {
      const single = await store.findVenuesByAliases(phrases);
      groupedHits = new Map([...single.entries()].map(([k, v]) => [k, [v]]));
    }
    if (groupedHits && groupedHits.size > 0) {
      // Pick longest matched alias for specificity (e.g. "red rocks" over "rocks").
      const bestAlias = [...groupedHits.keys()].sort((a, b) => b.length - a.length)[0];
      const byId = new Map<string, { id: string; name: string; city?: string; region?: string }>();
      for (const [alias, list] of groupedHits.entries()) {
        if (alias === bestAlias || alias.includes(bestAlias) || bestAlias.includes(alias)) {
          for (const v of list) {
            if (!byId.has(v.id)) byId.set(v.id, v);
          }
        }
      }
      const matched = [...byId.values()];
      if (matched.length > 0) {
        matchedVenueAlias = bestAlias;
        out.venueIds = matched.map((v) => v.id);
        const primary = matched.find((v) => v.city && v.region) ?? matched.find((v) => v.city) ?? matched[0];
        out.venueHint = primary.name;
        out.venueId = primary.id;
        if (primary.city) out.venueCity = primary.city;
        if (primary.region) out.venueRegion = primary.region;
      }
    }
  }

  // 3. Same-night anchor inference for afterparties / preparties without a full startDate.
  // Borrows ONLY date (±1 day window) and city/region — never the anchor's venue.
  if (isAfterparty && !input.startDate) {
    const remainingWords = normalizeName(remaining.join(' '))
      .split(' ')
      .filter((w) => w.length >= 2 && !EVENT_NOISE.has(w));

    // Prefer user's own events (slim projection first to protect Supabase egress).
    const events =
      typeof store.listEventSummaries === 'function'
        ? await store.listEventSummaries()
        : typeof store.listEvents === 'function'
          ? await store.listEvents()
          : [];

    const scoredEvents: Array<{
      ev: Pick<LoggedEvent, 'id' | 'name' | 'year' | 'startDate' | 'endDate' | 'venue' | 'city' | 'region'> & {
        seen?: LoggedEvent['seen'];
      };
      score: number;
    }> = [];
    for (const ev of events) {
      if (ev.id === input.eventId) continue;
      if (!ev.startDate || !FULL_DATE_RE.test(ev.startDate)) continue;
      const evYear = ev.year ?? Number(ev.startDate.slice(0, 4));
      if (year && evYear !== year) continue;
      if (QUALIFIER_RE.test(ev.name)) continue; // don't anchor an afterparty on another afterparty

      const evNameNorm = ` ${normalizeName(ev.name)} `;
      const venueMatch = venueMatchesHint(ev.venue, out.venueHint, matchedVenueAlias);
      const festMatch = remainingWords.length > 0 && remainingWords.every((w) => evNameNorm.includes(` ${w} `));
      if (!venueMatch && !festMatch) continue;

      const artistMatch = Boolean(
        (out.artistKey &&
          ((ev.seen ?? []).some((s) => s.key === out.artistKey) || evNameNorm.includes(` ${normalizeName(out.artistKey)} `))) ||
          (out.artistName && evNameNorm.includes(` ${normalizeName(out.artistName)} `)),
      );
      const score = (artistMatch ? 4 : 0) + (venueMatch ? 2 : 0) + (festMatch ? 1 : 0);
      scoredEvents.push({ ev, score });
    }

    scoredEvents.sort((a, b) => b.score - a.score || (a.ev.startDate ?? '').localeCompare(b.ev.startDate ?? ''));
    const bestEvent = scoredEvents[0]?.ev;
    if (bestEvent?.startDate) {
      out.anchorSource = 'user_event';
      out.anchorEventId = bestEvent.id;
      out.anchorDate = bestEvent.startDate;
      out.dateWindow = { from: addDays(bestEvent.startDate, -1), to: addDays(bestEvent.endDate ?? bestEvent.startDate, 1) };
      out.anchorCity = bestEvent.city ?? out.venueCity;
      out.anchorRegion = bestEvent.region ?? out.venueRegion;
      return out;
    }

    // Fallback to shared event_editions by ALL matched venueIds or artistKey (1 batched slim call).
    let editions: Array<{ id: string; name: string; year: number; startDate?: string; venue?: string }> = [];
    if (out.venueIds.length > 0 && typeof store.listEditionsByVenueIds === 'function') {
      editions = await store.listEditionsByVenueIds(out.venueIds);
    } else if (out.artistKey && typeof store.listEditionsByArtistKey === 'function') {
      editions = await store.listEditionsByArtistKey(out.artistKey);
    }

    const scoredEditions: Array<{ ed: (typeof editions)[number]; score: number }> = [];
    for (const ed of editions) {
      if (!ed.startDate || !FULL_DATE_RE.test(ed.startDate)) continue;
      if (year && ed.year !== year) continue;
      if (QUALIFIER_RE.test(ed.name)) continue;

      const edNameNorm = ` ${normalizeName(ed.name)} `;
      const venueMatch = venueMatchesHint(ed.venue, out.venueHint, matchedVenueAlias);
      const artistMatch = Boolean(
        (out.artistKey && edNameNorm.includes(` ${normalizeName(out.artistKey)} `)) ||
          (out.artistName && edNameNorm.includes(` ${normalizeName(out.artistName)} `)),
      );
      if (!venueMatch && !artistMatch) continue;
      if (out.venueHint && !venueMatch && !remainingWords.every((w) => edNameNorm.includes(` ${w} `))) continue;

      scoredEditions.push({ ed, score: (artistMatch ? 4 : 0) + (venueMatch ? 2 : 0) });
    }
    scoredEditions.sort((a, b) => b.score - a.score || (a.ed.startDate ?? '').localeCompare(b.ed.startDate ?? ''));
    const bestEdition = scoredEditions[0]?.ed;
    if (bestEdition?.startDate) {
      out.anchorSource = 'edition';
      out.anchorEditionId = bestEdition.id;
      out.anchorDate = bestEdition.startDate;
      out.dateWindow = { from: addDays(bestEdition.startDate, -1), to: addDays(bestEdition.startDate, 1) };
      out.anchorCity = out.venueCity;
      out.anchorRegion = out.venueRegion;
    }
  }

  return out;
}
