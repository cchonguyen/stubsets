# Format and badges (spec)

Status: scope approved by Charlie 2026-12-10 in the project thread "Make Format and Labels automatic". Slices 70.1 to 70.10.

## Why

Format and Labels go unused because they ask the person to type after the fact. Format today is free text on the personal log (`logged_events.format`, migration 0007), used on 15 of Charlie's 116 events, and those 15 mix four ideas: setting (Indoor, Outdoor, Rooftop), price (Free), house rules (No Phones) and event type (Warehouse party, Cruise, Convention, Residency). Labels are Manage records on venues and series (`entities.kind = 'label'`, migration 0016), mostly venue types, never on events.

Goal: the app fills Format and works out badges from data it already has; the person only corrects.

## Charlie's decisions (2026-12-10)

- Format is **one shared value per edition** that everyone sees. The owner's value wins. Every change goes through `writeEdition`, is logged and undoable.
- The Format list is **as broad as possible** (list below).
- **Dropped:** Out of town and Trip (a home base is arbitrary and people move), Solo (cannot be known), personal one-tap chips.
- Badges show for members too, each person only on their own events.
- Muse Ember (free week to 2026-12-15) collects quoted Format wording from saved pages; this work imports it as suggestions.

## Format

### The list (fixed keys, shown words)

festival (Festival), camping_festival (Camping festival), concert (Concert), theater (Theater show), arena (Arena or stadium show), amphitheatre (Amphitheatre show), club_night (Club night), warehouse (Warehouse party), underground_rave (Underground rave), circuit_party (Circuit party), afterparty (Afterparty), pre_party (Pre-party), open_air (Open-air party), day_party (Day party), pool_party (Pool party), rooftop (Rooftop party), boat (Boat party), block_party (Block party), showcase (Label or showcase night), charity (Charity or benefit), listening_party (Album or listening party), broadcast (Livestream or broadcast set), silent_disco (Silent disco), convention (Convention or expo), private (Private event), free_public (Free public event).

Grouped into four categories in the picker and bulk menu: Festivals & concerts, Club & nightlife, Day & outdoor, Special & other.

The list lives in one code file (`src/shared/formats.ts`). Adding a value is a code change, not a migration.

### House rules

A separate optional multi-value edition field for facts that are not a Format: No phones, 21+, 18+, All ages, Free. Same writer, log and undo as Format.

### Setting

Indoor, Outdoor, Rooftop or On water, worked out at read time, never stored on the edition: from the Format when it implies one (club night: Indoor; rooftop: Rooftop; boat: On water; open-air, block party, pool party, amphitheatre, camping festival: Outdoor), otherwise from the linked canonical venue's shared `setting` (`canonical_venues.setting`, migration 0086). Empty otherwise.

### Venue default Format (migration 0086)

Shared canonical venues can hold an optional `default_format` and `setting` (edited in Manage > Venues or seeded once from Manage venue labels in Manage > Tools > Fill Formats). Linked editions with no Format inherit their venue's `default_format` live at read time (labelled "From venue"); an edition's own Format always wins.

### How Format gets filled (in order; first that applies wins; never over an owner or typed value)

1. **Owner or member choice** on the event page or a bulk set. Owner: always wins. Member: fills an empty Format; on a filled one it becomes a proposal under Needs you.
2. **Quoted page wording** (Muse free-week export, later any guarded reader read): a fetched page states it, with a verbatim quote and URL. Offered as one-tap suggestions in Needs you; a bulk "Accept all" accepts them. Accepted = verified.
3. **Rules in code** (`src/server/events/formatGuess.ts`, built in 70.1), each with a stated reason and named inputs:
   - Event name words (whole-word, case-insensitive): afterparty, after party, pre-party, pool party, block party, boat party, cruise, rooftop, warehouse, silent disco, listening party, showcase, charity, benefit, fundraiser, Boiler Room (broadcast), circuit party, day party, expo, convention. Checked first, so an afterparty with 6 acts is not a Festival.
   - Festival: the edition's scale is festival (`scale.ts`); Camping festival only from rule 2.
   - Venue label (owner's labels): Nightclub: Club night; Warehouse Party: Warehouse party; Underground Rave: Underground rave; Arena/Stadium: Arena or stadium show; Amphitheatre: Amphitheatre show; Concert Hall: Concert; Cruise: Boat party; Rooftop: Rooftop party; Pool Party: Pool party; Block Party: Block party; Circuit Party: Circuit party; Afterparty: Afterparty.
   - No rule fires: Format stays empty. No capacity rule (0 of 56 venues have a capacity).
   Rule guesses fill an empty edition Format under actor `system:format-guess`, logged and undoable, with the reason shown on hover. Per verify-by-default they count as verified; the person corrects instead of confirming. A rule guess shows the "Inferred" label (italic, "· Inferred") on event detail and in the table, with its reason and inputs; owner, member and quoted Formats do not (Charlie, 2026-12-14).

### Existing values

The 15 personal Format values are mapped once by a dry run the owner reads first: type words go to the edition Format (if empty), Free and No Phones go to house rules, Indoor, Outdoor and Rooftop are dropped (Setting covers them). `logged_events.format` stays read-only for one release, then is dropped in a later migration.

## Badges

Worked out at read time from one person's own log (`src/services/badges.ts`, pure). Never stored, never in shared tables, never shown to anyone else, never on share pages. Counted only for events the person went to.

| Badge | Rule |
|---|---|
| First time | first event where this person saw the act |
| Saw again ×N | Nth time seeing the act |
| Reunion | first time seeing the act in 5+ years |
| Back-to-back | the person went to events on consecutive days |
| Marathon | 5+ acts seen at one event |
| b2b on the bill | a seen set is a b2b |
| Weeknight | starts Monday to Thursday |
| With friends | companions listed (an empty list shows nothing) |
| Residency | same act, same venue, 3+ times within 6 months |
| Regular | 5th or later visit to the venue |
| Firsts | first festival, first visit to a venue, first event in a city |
| Weather | Rain, Hot (95°F+), Cold (45°F or less), from the edition's stored weather |
| Sunrise set | a seen set with a source start time 4 to 8 AM (few events have set times) |

## Where it shows

- Event detail: Format picker (one choice from the list, searchable), house rules, Setting, badge row.
- Table and Map: Format and Setting filters read the edition; a Badges filter.
- Table: bulk "Set Format" on a filtered list (owner writes; member fills empty only).
- Stats (`?view=stats&tab=patterns`, `src/components/PatternsView.tsx`, `src/components/patterns/PatternIcons.tsx`, `src/services/stats.ts`): Graphic & Pictograph Data Studio (upgraded 2027-01-01, Slices 88.16–88.17) with a tilted `PostIt` highlight strip, VU-meter Discovery equalizer (`Last 6 yrs / All`), auto-scaled icon-unit Format Passport pictograph matrix (toggleable to `4 Groups / Exact` stacked bars with inline group drilldown and `.hatch` unset segments), illustrated 4-scene Setting split (`Indoor`, `Outdoor`, `Rooftop`, `On water`), normalized 50-person Crowd loyalty waffle + longest-followed timeline (`ArtistAvatar`), Weather circular arc gauges + `1 symbol = 1 show` raindrop/sun/snowflake counters, 12-month Polar Rose season wheel (including month-only records) + stacked-pip weekday show-day equalizer (`daysAttended` or `startDate..endDate`), and clickable Show Habits emblem stamp wall deep-linking to `TableView`.
- Share pages: Format and Setting only.

## Not in scope

Home base, travel and distance badges, Solo, personal chips, venue capacity lookups (a later Wikipedia-in-code job), AI calls outside the guarded reader.
