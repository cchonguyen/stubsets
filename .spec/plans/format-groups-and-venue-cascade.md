# Plan: Format Groups, Charity Format, Venue Cascading & Outdoor/Setting Fix

Approved by Charlie 2026-12-22 via `/grill-me`. Spec: [docs/specs/format-and-badges.md](../../docs/specs/format-and-badges.md).

## Aligned Decisions
1. **Shared Venue `setting` + Format override:** Store optional `setting` (`indoor` | `outdoor` | `rooftop` | `water`) on `canonical_venues`. At read time, `Setting` resolves as `Format's implied setting > Venue's setting`. Seed existing venues from Manage labels and clean up duplicate standalone `Indoor`/`Outdoor` Manage labels.
2. **Live read-time Venue → Edition Format cascading:** Store optional `default_format` on `canonical_venues`. At read time, `effectiveFormat = edition.format ?? venue.defaultFormat` (shown as `"From venue"` on Event Detail; edition-level Format always wins, zero fan-out writes).
3. **4 Format groups:** `Festivals & concerts` (6), `Club & nightlife` (6), `Day & outdoor` (6), `Special & other` (8).
4. **Charity format:** `key: 'charity'`, label `'Charity or benefit'`, group `'special'`, no implied setting, with `formatGuess` name-word matching (`charity`, `benefit`, `fundraiser`).

## Slices
- **79.1:** Add `FormatGroup`, 4 groups, and `charity` (`Charity or benefit`) in `src/shared/formats.ts`; add name-word rule in `src/server/events/formatGuess.ts`; render grouped sections in `FormatPicker.tsx` and `<optgroup>` in `BulkFormat.tsx`; update spec and tests.
- **79.2:** Add `supabase/migrations/0086_venue_format_setting.sql` (`default_format`, `setting` on `canonical_venues`) and wire slim read/write support in `LineupStore`, `SupabaseLineupStore`, and `FileLineupStore` (with tests).
- **79.3:** Wire live read-time inheritance (`edition.format ?? venue.defaultFormat` and `settingOf(effectiveFormat, venue.setting)`) into event list/detail APIs, `EventDetail` ("From venue" label), Table/Map filters, and Share page (with tests).
- **79.4:** Add Setting and Default Format pickers on shared venues in Manage > Venues and a one-time preview/apply seed tool in Manage > Tools to migrate existing Manage venue labels (`Outdoor`/`Indoor`/venue types) onto `canonical_venues` and clean up duplicate `Indoor`/`Outdoor` Manage labels.
- **79.6:** Show shared canonical editions on Manage > Venues (owner-only, slim `listEditionsByVenueIds` query).
