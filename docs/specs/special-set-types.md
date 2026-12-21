# Special set types

Status: approved by Charlie 2026-12-15 (thread "Flag special set types automatically"). Plan: [.spec/plans/special-set-types.md](../../.spec/plans/special-set-types.md). Slices 75.1 to 75.7.

## Why
Every act has one free-text Set (`performances.set`, migration 0030; `logged_events.seen[].set`). The editor offers only DJ Set and Live, and the stored wordings mix real set types with band credits, MC credits and causes. Lineups annotate a set only when it is unusual, so a billed note already means the set is special. Nothing should ask the person to mark ordinary sets.

## Rules
- A blank set is a normal set and shows nothing. Never default or guess DJ or Live (AGENTS.md: never invent data).
- A set type comes only from the lineup's own words (fetched or pasted lineup, ticket email billing) or a person's pick. Nothing is worked out from set times, genre or the artist's usual style (Charlie: "Inferring is too arbitrary").
- The stored text stays verbatim. The type is read in code from it (`src/shared/setTypes.ts`), so no migration.
- The set lives on the shared edition's act and shows for every member who saw it. The owner's pick always wins; a member fills an empty set; a member's different pick stays on their own seen act and shows only to them. Every shared write goes through `writeEdition` (logged, undoable).
- DJ Set and Live stay as the editor's first two buttons.

## Types (17, from the live data review on 2026-12-15)
| Group | Type key | Label | Wordings it covers (examples from the data) |
|---|---|---|---|
| How it's played | `dj` | DJ set | DJ Set, DJ, Sound System, Club Set |
| | `live` | Live | Live, Live Set, Live 3.0 |
| | `hybrid` | Hybrid | Hybrid Set, Hybrid Live, Hybrid Warfare Set |
| | `acoustic` | Acoustic | Acoustic, Unplugged, Stripped |
| | `vinyl` | Vinyl only | All Vinyl Set, Vinyl Only |
| | `av` | Audiovisual | A/V, 360, 5D, In The Round, Laser Harp |
| When | `opening` | Opening | Opening Set, Opening Ceremony |
| | `sunset` | Sunset | Sunset, Sunset Set |
| | `sunrise` | Sunrise | Sunrise Set, Daybreak Session |
| | `closing` | Closing | Closing Set |
| | `open_to_close` | Open to Close | Open to Close, Open-to-Close Set |
| | `extended` | Extended | Extended Set, All Night Long |
| | `afterhours` | After hours | After Hours Set |
| What's played | `genre` | Genre set | House Set, Techno Set, Trance Set, DnB, Hardstyle Set, Bass Set, Riddim Set, YeeDM Set, K-Pop Set, Grave Rave Set |
| | `throwback` | Throwback | Throwback Set, Classics, Decades |
| | `anniversary` | Anniversary or album show | 30 Years, 30 Years of Endtroducing, Album in full |
| Named show | `show` | Named show | anything after "presents" / "pres.", e.g. HOLO, CHROMA, Xtreme |

A wording that matches no type and does not follow "presents" is not a set type. Left out because the data has none: Debut, Farewell, Orchestral, Secret set.

## Not set types
About a third of stored values: band credits ("Jaret Ray Reddick (Bowling For Soup)", "Nineteen85 of dvsn", "Desert Hearts Crew"), "with MC Dino", "& Friends", Warped Tour causes ("PETA2", "Keep A Breast"), "Set 2", one B2B pair and "?". They show as plain text with no special flag. An owner list in Data health (Manage > Needs you > Data health, "Set notes that aren't set types") groups them by their words: Clear removes the note, Named show keeps it as `presents <name>`. Both go through `setActSet` and `writeEdition` (logged, undoable).

A named show is stored as `presents <name>` when picked or fixed; a lineup's own "X presents HOLO" keeps `HOLO` and is typed from its quote.

## API
- `POST /api/events/:id/set` `{ artistKey, slotId?, set }`: owner writes or clears; member fills an empty set, else `{ personal: true }`.
- `GET /api/manage/canonical/set-notes`, `POST /api/manage/canonical/set-notes/fix` `{ editionId, artistKey, slotId?, fix: 'clear' | 'show' }`: owner only.

## Where it shows
- Event detail act row: a pill with the type label, plus the wording when it adds something (genre word, show name).
- Act editor: DJ Set, Live, then the other 15 types; Clear.
- Badges: "Special set" when a set you saw has a type.
- Artist page: how many of your sets of that artist were special.
