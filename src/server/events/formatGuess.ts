// Guess an edition's Format from what the app already records (docs/specs/format-and-badges.md).
// Pure: the caller passes the inputs. Each guess names its inputs and reason; with no clue the answer
// is null and Format stays empty. Never used over an owner's or a typed Format (the writer checks).

import { isFormatKey } from '../../shared/formats';

export interface FormatGuessInput {
  name: string; // the edition or event name
  festival?: boolean; // eventScale() said festival, or matched series.kind === 'festival'
  festivalReason?: string; // its reason, e.g. "Festival series" or "3 days"
  isAfterparty?: boolean; // prevents an afterparty/preparty derivative from inheriting festival scale/series
  startDate?: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  stageCount?: number;
  billSize?: number;
  eventTypeHints?: string[];
  venueLabels?: string[]; // names of the labels on the venue (owner's Manage labels)
  venueDefaultFormat?: string | null; // canonical_venues.default_format when unambiguous across fan-out rows
}

export interface FormatGuess {
  format: string; // a key from src/shared/formats.ts
  by: 'name' | 'scale' | 'venue-label' | 'venue';
  reason: string;
  inputs: string[];
}

// Whole words or phrases in the event name, most specific first.
const NAME_WORDS: Array<[RegExp, string]> = [
  [/\bsilent disco\b/i, 'silent_disco'],
  [/\b(?:album |listening )(?:release )?party\b|\blistening session\b/i, 'listening_party'],
  [/\bboiler room\b/i, 'broadcast'],
  [/\bafter[- ]?party\b/i, 'afterparty'],
  [/\bpre[- ]?party\b/i, 'pre_party'],
  [/\bpool party\b/i, 'pool_party'],
  [/\bblock party\b/i, 'block_party'],
  [/\bcircuit party\b/i, 'circuit_party'],
  [/\bday party\b/i, 'day_party'],
  [/\bboat party\b|\bcruise\b/i, 'boat'],
  [/\brooftop\b/i, 'rooftop'],
  [/\bwarehouse\b/i, 'warehouse'],
  [/\bshowcase\b/i, 'showcase'],
  [/\b(?:charity|benefit|fundraiser)\b/i, 'charity'],
  [/\b(?:expo|convention)\b/i, 'convention'],
];

// The owner's venue label names (case-insensitive) and the Format each means.
const VENUE_LABELS: Record<string, string> = {
  nightclub: 'club_night',
  'warehouse party': 'warehouse',
  'underground rave': 'underground_rave',
  'arena/stadium': 'arena',
  amphitheatre: 'amphitheatre',
  amphitheater: 'amphitheatre',
  'concert hall': 'concert',
  cruise: 'boat',
  rooftop: 'rooftop',
  'pool party': 'pool_party',
  'block party': 'block_party',
  'circuit party': 'circuit_party',
  afterparty: 'afterparty',
};

export function guessFormat(input: FormatGuessInput): FormatGuess | null {
  const name = input.name ?? '';
  for (const [re, format] of NAME_WORDS) {
    const m = re.exec(name);
    if (m) return { format, by: 'name', reason: `The name says "${m[0]}"`, inputs: [`name: ${name}`] };
  }
  const hints = new Set((input.eventTypeHints ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean));
  if (hints.has('afterparty')) {
    return { format: 'afterparty', by: 'scale', reason: 'Event type hint: afterparty', inputs: ['eventTypeHints'] };
  }
  if (hints.has('pre_party')) {
    return { format: 'pre_party', by: 'scale', reason: 'Event type hint: pre_party', inputs: ['eventTypeHints'] };
  }
  const isDerivative = Boolean(input.isAfterparty);
  if (input.festival && !isDerivative) {
    const why = input.festivalReason?.trim();
    return { format: 'festival', by: 'scale', reason: why ? `Festival: ${why}` : 'Festival', inputs: ['scale'] };
  }
  // Rule 3: structural payload signals (multi-stage, multi-day span, bill >= 8, or festival hint).
  // Never infer solo 'concert' from a 1-artist web scrape.
  if (!isDerivative) {
    if ((input.stageCount ?? 0) >= 2 || hints.has('multi_stage')) {
      return { format: 'festival', by: 'scale', reason: 'Multi-stage event', inputs: ['stageCount/eventTypeHints'] };
    }
    if (
      input.startDate &&
      input.endDate &&
      /^\d{4}-\d{2}-\d{2}$/.test(input.startDate) &&
      /^\d{4}-\d{2}-\d{2}$/.test(input.endDate) &&
      input.endDate > input.startDate
    ) {
      return { format: 'festival', by: 'scale', reason: `Multi-day span (${input.startDate} to ${input.endDate})`, inputs: ['date span'] };
    }
    if ((input.billSize ?? 0) >= 8) {
      return { format: 'festival', by: 'scale', reason: `Large lineup (${input.billSize} acts)`, inputs: ['billSize'] };
    }
    if (hints.has('festival')) {
      return { format: 'festival', by: 'scale', reason: 'Event type hint: festival', inputs: ['eventTypeHints'] };
    }
    if (hints.has('club_night')) {
      return { format: 'club_night', by: 'scale', reason: 'Event type hint: club_night', inputs: ['eventTypeHints'] };
    }
  }
  const labels = (input.venueLabels ?? []).map((l) => l.trim()).filter(Boolean);
  const hits = [...new Set(labels.map((l) => VENUE_LABELS[l.toLowerCase()]).filter((f): f is string => Boolean(f)))];
  if (hits.length === 1) {
    const label = labels.find((l) => VENUE_LABELS[l.toLowerCase()] === hits[0])!;
    return { format: hits[0], by: 'venue-label', reason: `The venue is labelled ${label}`, inputs: [`venue label: ${label}`] };
  }
  const venueDefault = input.venueDefaultFormat?.trim();
  if (venueDefault && isFormatKey(venueDefault)) {
    return { format: venueDefault, by: 'venue', reason: 'Venue default format', inputs: ['venue default_format'] };
  }
  return null; // no clue, or venue labels that disagree
}
