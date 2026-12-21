// The fixed list of special set types (docs/specs/special-set-types.md). A blank set is a normal set.
// The stored set text stays as the lineup wrote it; its type is read here, from words only, never guessed.
// Runs in the browser and on the server, so it imports nothing. Adding a type is a code change.

export type SetGroup = 'played' | 'when' | 'what' | 'show';

export interface SetTypeDef {
  key: string;
  label: string;
  group: SetGroup;
  words: RegExp; // matches the stored wording when it names this type
}

// Order matters: the first match wins, so narrower types come before broader ones (Hybrid before Live).
// Genre words a bill uses for a genre set.
const GENRES = String.raw`house|techno|tech house|trance|psytrance|dnb|d&b|drum\s*(?:&|and|n)\s*bass|jungle|hardstyle|hardcore|dubstep|bass|riddim|disco|garage|breaks|yeedm|k-?pop|emo|grave rave|ambient|hip[\s-]?hop|r&b|edm|melodic|trap|grime`;

export const SET_TYPES: readonly SetTypeDef[] = [
  { key: 'hybrid', label: 'Hybrid', group: 'played', words: /\bhybrid\b/i },
  { key: 'vinyl', label: 'Vinyl only', group: 'played', words: /\b(?:all[\s-]vinyl|vinyl[\s-]only|vinyl\s+set)\b/i },
  { key: 'acoustic', label: 'Acoustic', group: 'played', words: /\b(?:acoustic|unplugged|stripped)\b/i },
  { key: 'av', label: 'Audiovisual', group: 'played', words: /(?:\ba\s*\/\s*v\b|\baudio[\s-]?visual\b|(?:^|\s)360\b|\b5d\b|\bin the round\b|\blaser\b)/i },
  { key: 'sunrise', label: 'Sunrise', group: 'when', words: /\b(?:sunrise|daybreak)\b/i },
  { key: 'sunset', label: 'Sunset', group: 'when', words: /\bsunset\b/i },
  { key: 'opening', label: 'Opening', group: 'when', words: /\bopening\b/i },
  { key: 'closing', label: 'Closing', group: 'when', words: /\bclosing\b/i },
  { key: 'open_to_close', label: 'Open to Close', group: 'when', words: /\bopen[\s-]to[\s-]close\b/i },
  { key: 'extended', label: 'Extended', group: 'when', words: /\b(?:extended|all night long|marathon)\b/i },
  { key: 'afterhours', label: 'After hours', group: 'when', words: /\bafter[\s-]?hours\b/i },
  { key: 'throwback', label: 'Throwback', group: 'what', words: /\b(?:throwback|classics?|decades|old[\s-]school)\b/i },
  { key: 'anniversary', label: 'Anniversary or album show', group: 'what', words: /\b(?:anniversary|\d+\s+years?\b|album\s+(?:in full|show|set))/i },
  // A genre word followed by "set" ("House Set", "Riddim Set"), or the genre alone ("DnB"); never a genre word
  // inside a longer name ("Pass The Bass").
  { key: 'genre', label: 'Genre set', group: 'what', words: new RegExp(`(?:\\b(?:${GENRES})\\s+set\\b|^(?:${GENRES})$)`, 'i') },
  { key: 'dj', label: 'DJ set', group: 'played', words: /\b(?:dj(?:[\s-]?set)?|sound\s*system|club\s+set)\b/i },
  { key: 'live', label: 'Live', group: 'played', words: /\blive\b/i },
  { key: 'show', label: 'Named show', group: 'show', words: /^(?:(?:presents|pres\.?)\s+\S|redux$|retrospective$)/i },
];

const BY_KEY = new Map(SET_TYPES.map((t) => [t.key, t]));
export const setTypeByKey = (key: string): SetTypeDef | undefined => BY_KEY.get(key);

// Wordings that are credits, not set types: "w/ MC Dino", "& Friends", "of dvsn", "Set 2", "A + B".
const NOT_A_SET = /^(?:w\/|with\b|&|and friends\b|of\b|feat\.?\b|ft\.?\b|\(?\d+(?:st|nd|rd|th)\s+set\)?$|set\s+\d+$|\?+$)|\s\+\s|\bb2b\b/i;

function clean(raw: string): string {
  let t = raw.trim();
  if ((t.startsWith('(') && t.endsWith(')')) || (t.startsWith('[') && t.endsWith(']'))) t = t.slice(1, -1).trim();
  return t;
}

// The type a stored set wording names, or undefined when it is not a special set type.
// quote: the act's source quote, when there is one; "X presents <set>" there makes the set a Named show.
export function setTypeOf(raw?: string | null, quote?: string | null): SetTypeDef | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const t = clean(raw);
  if (!t || NOT_A_SET.test(t)) return undefined;
  for (const def of SET_TYPES) if (def.words.test(t)) return def;
  if (quote && presentsIn(quote, t)) return BY_KEY.get('show');
  return undefined;
}

function presentsIn(quote: string, set: string): boolean {
  const escaped = set.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b(?:presents?|pres\\.?)\\s+${escaped}`, 'i').test(quote);
}

// The words to show beside the type label: the genre or show name, or nothing when the label says it all.
export function setDetail(raw: string | null | undefined, def: SetTypeDef): string | undefined {
  if (!raw) return undefined;
  const t = clean(raw).replace(/^(?:presents|pres\.?)\s+/i, '');
  if (def.key === 'genre' || def.key === 'show' || def.key === 'anniversary' || def.key === 'av') {
    return t.toLowerCase() === def.label.toLowerCase() ? undefined : t;
  }
  return undefined;
}

// The text a person's pick stores. DJ Set and Live keep their old wording; a Named show needs its name, so it has none.
const PICK_WORDING: Record<string, string> = {
  dj: 'DJ Set', live: 'Live', hybrid: 'Hybrid Set', acoustic: 'Acoustic', vinyl: 'Vinyl Only', av: 'A/V',
  opening: 'Opening Set', sunset: 'Sunset Set', sunrise: 'Sunrise Set', closing: 'Closing Set', open_to_close: 'Open to Close', extended: 'Extended Set',
  afterhours: 'After Hours Set', throwback: 'Throwback Set', anniversary: 'Anniversary', genre: '',
};
export function storedWordingFor(key: string): string | undefined {
  const w = PICK_WORDING[key];
  return w ? w : undefined;
}
