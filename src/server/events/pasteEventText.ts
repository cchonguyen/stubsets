import { candidateId } from './backgroundCommit';
import { isoDate, MONTH_PATTERN, monthIndex } from '../lineup/months';
import { findDates } from './parse';
import { CODES, splitCity } from './regions';
import type { DetailCandidate, EventField } from './types';
import type { DetailsPasteDiagnostics } from './details';

// Local parser for pasted event/ticket text (copied AXS confirmations, RA blurbs, IG captions).
// Produces a single chooseOnly candidate with verbatim quotes from the pasted text.
// Never writes the pasted text into source_documents.

const MONTH_DAY_RE = new RegExp(`\\b(${MONTH_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i');
const DAY_MONTH_RE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\b`, 'i');
const LABELED_VENUE_RE = /^(?:venue|location|where)\s*:\s*(.+)$/i;
const LABELED_CITY_RE = /^(?:city|place)\s*:\s*(.+)$/i;
const LABELED_TITLE_RE = /^(?:event|show|title)\s*:\s*(.+)$/i;
const AT_PLACE_RE = /\bat\s+(?:the\s+)?([^,\n|·•]+?)(?:\s*[,·•-]\s*([A-Z][A-Za-z .'-]+,\s*[A-Z]{2}))?(?=[.\n|]|$)/;
const CITY_STATE_RE = /\b([A-Z][A-Za-z .'-]{1,35}),\s*([A-Z]{2})\b/;
const PURE_DATE_LINE_RE = new RegExp(
  `^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\\s+)?(?:${MONTH_PATTERN}\\s+\\d{1,2}|\\d{1,2}\\s+${MONTH_PATTERN}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}/\\d{2,4})`,
  'i',
);
const IGNORE_TITLE_LINE_RE = /^(?:your tickets?|order(?: confirmation|#)?|confirmation|receipt|doors?|showtime|date|time|venue|location|where|city|place|tickets?|price|total|subtotal|fees?|section|row|seat|buy tickets?)\b/i;

const PURCHASE_DATE_LABEL_RE =
  /(?:order\s+date|date\s+ordered|purchased(?:\s+on)?|issued(?:\s+on)?|receipt\s+date|transaction\s+date)\s*[:\-–—]?\s*$/i;
const EVENT_DATE_LABEL_RE =
  /(?:show\s+date|event\s+date|concert\s+date|date\s+of\s+event|doors|when)\s*[:\-–—]?\s*$/i;

function clausePrefixBefore(text: string, quote: string): string {
  const idx = text.indexOf(quote);
  if (idx < 0) return '';
  const before = text.slice(0, idx);
  const clause = before.split(/[\n;|—–]/).pop() ?? '';
  return clause;
}

function extractDate(
  text: string,
  fallbackYear?: number,
): { startDate: string; endDate?: string; quote: string; datesFoundCount: number } | null {
  const allFull = findDates(text);
  if (allFull.length) {
    const scored = allFull.map((hit) => {
      const prefix = clausePrefixBefore(text, hit.quote);
      const isPurchase = PURCHASE_DATE_LABEL_RE.test(prefix);
      const isEvent = EVENT_DATE_LABEL_RE.test(prefix);
      return { hit, isPurchase, isEvent };
    });
    const nonPurchase = scored.filter((s) => !s.isPurchase);
    // Exclude purchase/order dates ONLY when another distinct event-context or later date exists.
    // Keep solitary dates (e.g. same-day walk-up or "Order #8421 — Show Date: Oct 12, 2024").
    const pool = nonPurchase.length > 0 ? nonPurchase : scored;
    pool.sort((a, b) => Number(b.isEvent) - Number(a.isEvent) || b.hit.startDate.localeCompare(a.hit.startDate));
    return { ...pool[0].hit, datesFoundCount: allFull.length };
  }
  if (!fallbackYear) return null;
  const md = text.match(MONTH_DAY_RE);
  if (md) {
    const start = isoDate(fallbackYear, monthIndex(md[1]), +md[2]);
    if (start) return { startDate: start, quote: md[0], datesFoundCount: 1 };
  }
  const dm = text.match(DAY_MONTH_RE);
  if (dm) {
    const start = isoDate(fallbackYear, monthIndex(dm[2]), +dm[1]);
    if (start) return { startDate: start, quote: dm[0], datesFoundCount: 1 };
  }
  return null;
}

function cleanVenue(raw: string): string {
  return raw
    .replace(/\s+(?:doors?|show|at\s+\d|pm|am)\b.*$/i, '')
    .replace(/\s*[,·•-]\s*$/, '')
    .trim();
}

function extractCityState(line: string): { city: string; region: string; country?: string; raw: string } | null {
  const m = line.match(CITY_STATE_RE);
  if (!m || !CODES.has(m[2])) return null;
  const split = splitCity({ city: `${m[1].trim()}, ${m[2]}` }, true, true);
  if (!split.city || !split.region) return null;
  return { city: split.city, region: split.region, country: split.country, raw: m[0] };
}

export function parsePastedEventTextWithDiagnostics(
  raw: string,
  fallbackYear?: number,
): { candidate: DetailCandidate | null; diagnostics: DetailsPasteDiagnostics } {
  const startedAt = Date.now();
  const inputLength = (raw ?? '').length;
  const text = (raw ?? '').replace(/\r\n?/g, '\n').trim();
  const finish = (
    candidate: DetailCandidate | null,
    datesFoundCount: number,
    extractedFields: DetailsPasteDiagnostics['extractedFields'],
  ) => ({
    candidate,
    diagnostics: {
      event: 'details_paste' as const,
      inputLength,
      datesFoundCount,
      extractedFields,
      candidateProduced: Boolean(candidate),
      durationMs: Math.max(0, Date.now() - startedAt),
    },
  });
  if (!text) {
    return finish(null, 0, { hasDate: false, hasVenue: false, hasCity: false, hasTitle: false });
  }
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const dateHit = extractDate(text, fallbackYear);
  let venue: string | undefined;
  let city: string | undefined;
  let region: string | undefined;
  let country: string | undefined;
  let title: string | undefined;
  const quotes: string[] = [];
  if (dateHit?.quote) quotes.push(dateHit.quote);

  for (const line of lines) {
    const tv = line.match(LABELED_TITLE_RE);
    if (tv && !title) {
      title = tv[1].trim();
      continue;
    }
    const vm = line.match(LABELED_VENUE_RE);
    if (vm && !venue) {
      const rest = vm[1].trim();
      const cs = extractCityState(rest);
      if (cs) {
        city = city ?? cs.city;
        region = region ?? cs.region;
        country = country ?? cs.country;
        const before = rest.slice(0, rest.indexOf(cs.raw)).replace(/[\s,·•-]+$/, '').trim();
        venue = cleanVenue(before || rest);
      } else {
        const parts = rest.split(/\s*,\s*/);
        venue = cleanVenue(parts[0] ?? rest);
      }
      quotes.push(rest);
      continue;
    }
    const cm = line.match(LABELED_CITY_RE);
    if (cm && !city) {
      const rest = cm[1].trim();
      const cs = extractCityState(rest);
      if (cs) {
        city = cs.city;
        region = cs.region;
        country = country ?? cs.country;
      } else {
        city = rest;
      }
      quotes.push(rest);
      continue;
    }
    if (!city) {
      const cs = extractCityState(line);
      if (cs) {
        city = cs.city;
        region = cs.region;
        country = country ?? cs.country;
        quotes.push(cs.raw);
        if (!venue) {
          const before = line.slice(0, line.indexOf(cs.raw)).replace(/[\s,·•—–-]+$/, '').trim();
          const cleanedBefore = before.replace(/^(?:at|@)\s+/i, '').trim();
          if (cleanedBefore && cleanedBefore.length <= 80 && !PURE_DATE_LINE_RE.test(cleanedBefore) && !IGNORE_TITLE_LINE_RE.test(cleanedBefore)) {
            venue = cleanVenue(cleanedBefore);
          }
        }
      }
    }
    if (!venue) {
      const am = line.match(AT_PLACE_RE);
      if (am) {
        const maybeVenue = cleanVenue(am[1]);
        if (maybeVenue && maybeVenue.length >= 3 && maybeVenue.length <= 80 && !/^\d/.test(maybeVenue)) {
          venue = maybeVenue;
          quotes.push(am[0]);
        }
      }
    }
  }

  if (!title) {
    title = lines.find(
      (l) =>
        l.length >= 3 &&
        l.length <= 120 &&
        !IGNORE_TITLE_LINE_RE.test(l) &&
        !PURE_DATE_LINE_RE.test(l) &&
        (!venue || l !== venue) &&
        !LABELED_VENUE_RE.test(l) &&
        !LABELED_CITY_RE.test(l),
    );
  }

  const fields: EventField[] = [];
  if (dateHit?.startDate) fields.push('startDate');
  if (dateHit?.endDate) fields.push('endDate');
  if (venue) fields.push('venue');
  if (city) fields.push('city');
  if (region) fields.push('region');
  if (country) fields.push('country');

  const extractedFields = {
    hasDate: Boolean(dateHit?.startDate),
    hasVenue: Boolean(venue),
    hasCity: Boolean(city),
    hasTitle: Boolean(title),
  };
  const datesFoundCount = dateHit?.datesFoundCount ?? 0;

  if (!fields.length) return finish(null, datesFoundCount, extractedFields);

  const candidate: DetailCandidate = {
    id: candidateId({ startDate: dateHit?.startDate, venue, name: title }),
    ...(title ? { name: title } : {}),
    ...(dateHit?.startDate ? { startDate: dateHit.startDate } : {}),
    ...(dateHit?.endDate ? { endDate: dateHit.endDate } : {}),
    ...(venue ? { venue } : {}),
    ...(city ? { city } : {}),
    ...(region ? { region } : {}),
    ...(country ? { country } : {}),
    chooseOnly: true,
    origin: 'pasted',
    sources: [
      {
        sourceType: 'user',
        sourceUrl: '',
        fields,
        ...(quotes.length ? { quote: [...new Set(quotes)].join(' · ').slice(0, 240) } : {}),
      },
    ],
  };
  return finish(candidate, datesFoundCount, extractedFields);
}

export function parsePastedEventText(raw: string, fallbackYear?: number): DetailCandidate | null {
  return parsePastedEventTextWithDiagnostics(raw, fallbackYear).candidate;
}
