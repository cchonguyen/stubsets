// The fixed Format list (docs/specs/format-and-badges.md). One Format per shared edition.
// Runs in the browser and on the server, so it imports nothing. Adding a value is a code change.

export type Setting = 'indoor' | 'outdoor' | 'rooftop' | 'water';
export type FormatGroup = 'shows' | 'nightlife' | 'outdoor' | 'special';

export interface FormatDef {
  key: string;
  label: string;
  group: FormatGroup;
  setting?: Setting; // the Setting this Format implies, when it implies one
}

export interface HouseRuleDef {
  key: string;
  label: string;
}

export const FORMAT_GROUPS: readonly { key: FormatGroup; label: string }[] = [
  { key: 'shows', label: 'Festivals & concerts' },
  { key: 'nightlife', label: 'Club & nightlife' },
  { key: 'outdoor', label: 'Day & outdoor' },
  { key: 'special', label: 'Special & other' },
];

export const FORMATS: readonly FormatDef[] = [
  { key: 'festival', label: 'Festival', group: 'shows' },
  { key: 'camping_festival', label: 'Camping festival', group: 'shows', setting: 'outdoor' },
  { key: 'concert', label: 'Concert', group: 'shows' },
  { key: 'theater', label: 'Theater show', group: 'shows', setting: 'indoor' },
  { key: 'arena', label: 'Arena or stadium show', group: 'shows' },
  { key: 'amphitheatre', label: 'Amphitheatre show', group: 'shows', setting: 'outdoor' },
  { key: 'club_night', label: 'Club night', group: 'nightlife', setting: 'indoor' },
  { key: 'warehouse', label: 'Warehouse party', group: 'nightlife', setting: 'indoor' },
  { key: 'underground_rave', label: 'Underground rave', group: 'nightlife' },
  { key: 'circuit_party', label: 'Circuit party', group: 'nightlife' },
  { key: 'afterparty', label: 'Afterparty', group: 'nightlife' },
  { key: 'pre_party', label: 'Pre-party', group: 'nightlife' },
  { key: 'open_air', label: 'Open-air party', group: 'outdoor', setting: 'outdoor' },
  { key: 'day_party', label: 'Day party', group: 'outdoor' },
  { key: 'pool_party', label: 'Pool party', group: 'outdoor', setting: 'outdoor' },
  { key: 'rooftop', label: 'Rooftop party', group: 'outdoor', setting: 'rooftop' },
  { key: 'boat', label: 'Boat party', group: 'outdoor', setting: 'water' },
  { key: 'block_party', label: 'Block party', group: 'outdoor', setting: 'outdoor' },
  { key: 'showcase', label: 'Label or showcase night', group: 'special' },
  { key: 'charity', label: 'Charity or benefit', group: 'special' },
  { key: 'listening_party', label: 'Album or listening party', group: 'special' },
  { key: 'broadcast', label: 'Livestream or broadcast set', group: 'special' },
  { key: 'silent_disco', label: 'Silent disco', group: 'special' },
  { key: 'convention', label: 'Convention or expo', group: 'special', setting: 'indoor' },
  { key: 'private', label: 'Private event', group: 'special' },
  { key: 'free_public', label: 'Free public event', group: 'special' },
];

export const SETTING_LABELS: Record<Setting, string> = { indoor: 'Indoor', outdoor: 'Outdoor', rooftop: 'Rooftop', water: 'On water' };

// Facts about an edition that are not a Format.
export const HOUSE_RULES: readonly HouseRuleDef[] = [
  { key: 'no_phones', label: 'No phones' },
  { key: 'age_21', label: '21+' },
  { key: 'age_18', label: '18+' },
  { key: 'all_ages', label: 'All ages' },
  { key: 'free', label: 'Free' },
];

const BY_KEY = new Map(FORMATS.map((f) => [f.key, f]));
const RULE_KEYS = new Set(HOUSE_RULES.map((r) => r.key));

export const isFormatKey = (key: string | null | undefined): boolean => Boolean(key && BY_KEY.has(key));
export const isHouseRuleKey = (key: string | null | undefined): boolean => Boolean(key && RULE_KEYS.has(key));
export const formatLabel = (key: string | null | undefined): string | undefined => (key ? BY_KEY.get(key)?.label : undefined);
export const formatGroupOf = (key: string | null | undefined): FormatGroup | undefined => (key ? BY_KEY.get(key)?.group : undefined);

// Non-festival side-event formats (afterparties, pre-parties, pool parties, day parties, club nights)
// attached to a sponsoring series. Excluded from festival/tour rollup counts and streaks.
export const SIDE_EVENT_FORMATS: ReadonlySet<string> = new Set([
  'afterparty',
  'pre_party',
  'pool_party',
  'day_party',
  'club_night',
]);
export const isSideEventFormat = (formatKey: string | null | undefined): boolean =>
  Boolean(formatKey && SIDE_EVENT_FORMATS.has(formatKey));

const SETTING_KEYS = new Set<Setting>(['indoor', 'outdoor', 'rooftop', 'water']);

// Setting from the Format when it implies one, otherwise from the venue's shared Setting (0086); empty otherwise.
export function settingOf(formatKey: string | null | undefined, venueSetting?: string | null): Setting | undefined {
  const implied = formatKey ? BY_KEY.get(formatKey)?.setting : undefined;
  if (implied) return implied;
  const g = venueSetting?.trim().toLowerCase() as Setting | undefined;
  return g && SETTING_KEYS.has(g) ? g : undefined;
}
