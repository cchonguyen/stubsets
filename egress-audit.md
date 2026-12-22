# Config & Architecture Files

## package.json
```
{
  "name": "livearchive",
  "description": "Personal concert tracking and lineup archive",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "dev": "tsx server.ts",
    "build": "vite build && node scripts/check-demo-isolation.mjs",
    "start": "tsx server.ts",
    "preview": "vite preview",
    "clean": "rm -rf dist",
    "typecheck": "tsc --noEmit && tsc --noEmit -p worker",
    "lint": "tsc --noEmit && tsc --noEmit -p worker",
    "test": "node --import tsx --test tests/*.test.ts packages/ticket-scanner/tests/*.test.ts",
    "test:rls": "node --import tsx --test tests/rls/*.test.ts",
    "cf:dev": "wrangler dev",
    "cf:deploy": "wrangler deploy"
  },
  "dependencies": {
    "@google/genai": "^2.4.0",
    "@livearchive/ticket-scanner": "file:packages/ticket-scanner",
    "@supabase/supabase-js": "^2.117.1",
    "@tailwindcss/vite": "^4.3.3",
    "@vitejs/plugin-react": "^6.1.1",
    "dotenv": "^17.2.3",
    "express": "^5.3.0",
    "leaflet": "1.9.4",
    "lucide-react": "^0.546.0",
    "motion": "^12.23.24",
    "react": "^19.0.1",
    "react-dom": "^19.0.1",
    "vite": "^8.3.0"
  },
  "devDependencies": {
    "@cloudflare/workers-types": "^5.20261019.1",
    "@types/express": "^5.0.6",
    "@types/leaflet": "1.9.12",
    "@types/node": "^22.14.0",
    "@types/react": "^19.3.0",
    "@types/react-dom": "^19.3.0",
    "tailwindcss": "^4.3.3",
    "tsx": "^4.21.0",
    "typescript": "^7.0.2",
    "wrangler": "^4.151.2"
  }
}
```

## wrangler.jsonc
```
// Cloudflare deployment. See "Deploying to Cloudflare" in ARCHITECTURE.md.
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "stubsets",
  "main": "worker/index.ts",
  "compatibility_date": "2026-10-01",
  // Execute the Worker near Supabase (us-east-1) to cut sequential PostgREST RTT.
  "placement": { "mode": "smart" },
  // Without this, every deploy erases plain-text variables set in the
  // dashboard (MULTI_USER, ACCESS_TEAM_DOMAIN, ACCESS_AUD). Keep them.
  "keep_vars": true,
  // Express, supabase-js and node:crypto need the Node.js APIs; this also
  // fills process.env from the vars and secrets below.
  "compatibility_flags": ["nodejs_compat"],
  // Needs each zone on the same Cloudflare account; the DNS records and
  // certificates are created on deploy. stubsets.com is the site. The other
  // two only forward to it (MOVED_HOSTS in src/server/site/publicPaths.ts).
  "routes": [
    { "pattern": "stubsets.com", "custom_domain": true },
    { "pattern": "www.stubsets.com", "custom_domain": true },
    { "pattern": "concert.charliechonguyen.com", "custom_domain": true }
  ],
  // Builds the frontend first, so a bare `wrangler deploy` (or Workers Builds
  // from GitHub) always ships a fresh dist/.
  "build": { "command": "npm run build" },
  "assets": {
    "directory": "./dist",
    // Unknown addresses get public/404.html (dist/404.html), not the app.
    "not_found_handling": "404-page",
    // The Worker's ASSETS binding serves the pages it lets through (see
    // worker/index.ts). Every page is listed so an old address forwards to
    // stubsets.com before any file is served. The share page (/s/<code>) and the old app addresses
    // are answered by the Worker before any static file, in either case of "s".
    "binding": "ASSETS",
    "run_worker_first": ["/", "/index.html", "/app", "/app.html", "/demo", "/privacy", "/privacy.html", "/terms", "/terms.html", "/unsubscribe", "/robots.txt", "/sitemap.xml", "/api/*", "/s", "/s/*", "/S", "/S/*", "/portraits/*"]
  },
  // ACCESS_TEAM_DOMAIN (https://<team>.cloudflareaccess.com) and ACCESS_AUD
  // (the Access application's audience tag) turn on the Worker's own check of
  // the Access sign-in token on every request except the share page. /api needs
  // them: without them, every /api request gets 503. OWNER_EMAIL (secret or
  // var) is the one sign-in allowed in single-owner mode (MULTI_USER not "on").
  "vars": {
    "NODE_ENV": "production",
    "GEMINI_EXTRACTION_MODEL": "gemini-flash-lite-latest",
    "GEMINI_DAILY_LIMIT": "50",
    "GEMINI_PER_MINUTE": "10",
    // Google Search grounding has no free-tier quota on this key (every call
    // returns 429). Turn on once billing is enabled for the Gemini project.
    "GEMINI_SEARCH_DISCOVERY": "off",
    // Reader provider defaults to Gemini after the Muse Ember free week ended on 2026-12-15.
    "READER_PROVIDER": "gemini",
    "SOURCE_CACHE": "on",
    // Workers Free allows 50 subrequests per request; 5 stay free for calls the
    // budget does not count (Access keys, cold start). Raise only on a paid plan.
    "SUBREQUEST_LIMIT": "45",
    "CLASHFINDER_HASH_FORMAT": "{username}{privateKey}",
    // Where Google sends you back after "Connect Gmail".
    "APP_URL": "https://stubsets.com",
    // Sender for notification emails; stubsets.com is verified in Resend.
    // Set here so each deploy replaces any older dashboard value.
    "EMAIL_FROM": "StubSets <notifications@stubsets.com>"
  },
  // Secrets (wrangler secret put): GEMINI_API_KEY, SUPABASE_URL,
  // SUPABASE_SERVICE_ROLE_KEY, CONTACT_EMAIL, TICKETMASTER_API_KEY,
  // SETLISTFM_API_KEY, BRAVE_SEARCH_API_KEY, CLASHFINDER_USERNAME, CLASHFINDER_PUBLIC_KEY or
  // CLASHFINDER_PRIVATE_KEY, IMPORT_TOKEN,
  // GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (Check email),
  // RESEND_API_KEY and EMAIL_UNSUBSCRIBE_SECRET (email notifications; optional EMAIL_FROM var).
  "r2_buckets": [
    { "binding": "PORTRAITS_BUCKET", "bucket_name": "stubsets-portraits" }
  ],
  "images": { "binding": "IMAGES" },
  "queues": {
    "producers": [{ "binding": "LOOKUP_QUEUE", "queue": "concert-tracker-lookups" }],
    "consumers": [
      {
        "queue": "concert-tracker-lookups",
        "max_batch_size": 1,
        "max_concurrency": 1,
        "max_retries": 3,
        "dead_letter_queue": "concert-tracker-lookups-dlq"
      }
    ]
  },
  "triggers": { "crons": ["*/15 * * * *"] },
  // Pull-request previews (Workers Builds runs `wrangler preview`). They get
  // the same plain settings but none of the secrets above, so a preview shows
  // the interface while its /api answers "not configured" and never touches
  // the Supabase data. Previews have no queue or R2 portrait bucket binding so
  // they can never send messages to the production queue or mutate production
  // portrait storage.
  "previews": {
    "vars": {
      "NODE_ENV": "production",
      "GEMINI_EXTRACTION_MODEL": "gemini-flash-lite-latest",
      "GEMINI_DAILY_LIMIT": "50",
      "GEMINI_PER_MINUTE": "10",
      "GEMINI_SEARCH_DISCOVERY": "off",
      "SUBREQUEST_LIMIT": "45",
      "CLASHFINDER_HASH_FORMAT": "{username}{privateKey}"
    }
  },
  "observability": { "enabled": true }
}
```

## public/_headers
```
/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Cross-Origin-Opener-Policy: same-origin-allow-popups
```

## server.ts
```
import express from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT || '3000', 10);

import { createDeps, createStore, LookupWorker } from './src/server/lineup/service';
import { accessGateFromEnv, localOwnerFromEnv } from './src/server/auth/config';
import { supabaseMemberStores } from './src/server/auth/members';
import { getSupabaseClient } from './src/server/supabase';
import { createApiApp } from './src/server/app';
import { backfillEntities, backfillVenuePlaces } from './src/server/entities/linkingStore';
import { oldAppLink } from './src/server/site/publicPaths';
import { handlePortraitAssetRequest } from './src/server/portraits/routes';
import { createDiskPortraitStorage } from './src/server/portraits/storage';
import { parseDailyBudget } from './src/server/portraits/spotify';

async function main() {
  const lineupStore = await createStore();
  await backfillEntities(lineupStore)
    .then(() => backfillVenuePlaces(lineupStore))
    .catch((err) => console.warn('Entity backfill failed:', err instanceof Error ? err.message : err));
  const portraitStorage = createDiskPortraitStorage(process.env.DATA_DIR || path.resolve(process.cwd(), 'data'));
  const lineupDeps = {
    ...createDeps(lineupStore),
    portraitStorage,
    portraitImages: null,
    spotifyClientId: process.env.SPOTIFY_CLIENT_ID?.trim() || undefined,
    spotifyClientSecret: process.env.SPOTIFY_CLIENT_SECRET?.trim() || undefined,
    spotifyDailyBudget: parseDailyBudget(process.env.SPOTIFY_PORTRAIT_DAILY_BUDGET),
  };
  const worker = new LookupWorker(lineupDeps);
  // Who may use /api (src/server/auth/config.ts). Nothing is open by default.
  // LOCAL_DEV_OWNER=on (development only) lets this machine use /api without Access.
  const localOwner = localOwnerFromEnv(process.env);
  const gate = localOwner ? { kind: 'local' as const } : accessGateFromEnv(process.env, () => supabaseMemberStores(getSupabaseClient()!));
  const app = createApiApp(lineupDeps, worker, gate, undefined, {
    portraitStorage,
    portraitImages: null,
    spotifyClientId: lineupDeps.spotifyClientId,
    spotifyClientSecret: lineupDeps.spotifyClientSecret,
    spotifyDailyBudget: lineupDeps.spotifyDailyBudget,
    kickPortraits: (jobId) => worker.kick(jobId),
  });
  worker.start();
  console.log(`Lineup store: ${lineupStore.kind}; Gemini: ${lineupDeps.gemini ? lineupDeps.gemini.model : 'not configured'}`);

  // Same-origin /portraits/* asset route mirroring worker/index.ts (public, no auth).
  app.use('/portraits', async (req, res, next) => {
    try {
      const url = new URL(req.originalUrl, 'http://localhost');
      const headers = new Headers();
      const ifNoneMatch = req.get('if-none-match');
      if (ifNoneMatch) headers.set('if-none-match', ifNoneMatch);
      const webReq = new Request(url.toString(), { method: req.method, headers });
      const webRes = await handlePortraitAssetRequest(webReq, portraitStorage);
      res.status(webRes.status);
      webRes.headers.forEach((value, key) => res.setHeader(key, value));
      if (webRes.body && req.method !== 'HEAD') {
        res.send(Buffer.from(await webRes.arrayBuffer()));
      } else {
        res.end();
      }
    } catch (err) {
      next(err);
    }
  });

  // The same addresses as the Worker (src/server/share/door.ts): old app links
  // go to /app, and /app is the app's page (app.html). "/" is the marketing page.
  app.use((req, res, next) => {
    const moved = oldAppLink(new URL(req.originalUrl, 'http://localhost'));
    if (moved) return res.redirect(302, moved);
    if (req.path === '/app') req.url = `/app.html${req.url.slice('/app'.length)}`;
    if (req.path === '/demo') req.url = `/app.html${req.url.slice('/demo'.length)}`;
    next();
  });

  // Mount Vite or static server
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.use((_req, res) => {
      res.status(404).sendFile(path.resolve(__dirname, 'dist', '404.html'));
    });
  }

  // Local owner mode listens on this machine only.
  app.listen(PORT, localOwner ? '127.0.0.1' : '0.0.0.0', () => {
    console.log(`StubSets server is running at http://0.0.0.0:${PORT}`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
```

## .env.example
```
# GEMINI_API_KEY: Gemini key. The reader only extracts names from pages the app
# fetched; without it, structured sources still work. A prepaid balance with
# auto top-up off is the outer spend wall. The local recall CLI also reads it.
# On Cloudflare, set keys with `npx wrangler secret put NAME` instead of this file.
GEMINI_API_KEY="MY_GEMINI_API_KEY"

# Model used for extraction (code default: gemini-3.5-flash-lite). Pin a
# dated or versioned model; "-latest" names are refused when READER_PROVIDER is set.
GEMINI_EXTRACTION_MODEL="gemini-3.5-flash-lite"

# Guarded reader (src/server/reader/). Every model call goes through it.
# Provider: "gemini" (default) or "workers-ai". Workers AI is a gated option
# that is not built yet; leave this unset or "gemini" for now.
# READER_PROVIDER="gemini"
# Kill switch: unset or "on" lets calls through; any other value blocks them.
# READER_ENABLED="on"
# MINIMAL, LOW, MEDIUM, HIGH or OFF (default LOW).
# READER_THINKING_LEVEL="LOW"
# A page longer than this many characters is skipped (default 200000).
# READER_MAX_INPUT_CHARS="200000"
# Characters read per call; longer text is read in windows (default 180000).
# READER_WINDOW_CHARS="180000"
# Circuit breaker: opens after this many failures (default 5), for this many minutes (default 30).
# READER_BREAKER_FAILURES="5"
# READER_BREAKER_COOLDOWN_MIN="30"
# Most reader calls one lookup job may make (default 6).
# READER_MAX_CALLS_PER_JOB="6"
# Estimated spend caps in US dollars (defaults 0.5 a day, 5 a month).
# READER_MAX_SPEND_DAY_USD="0.5"
# READER_MAX_SPEND_MONTH_USD="5"
# Output token caps: lineup reads (default 8192) and event details (default 1024).
# READER_MAX_OUTPUT_TOKENS="8192"
# READER_MAX_OUTPUT_TOKENS_DETAILS="1024"
# Workers AI model, used only once that provider is built (default @cf/zai-org/glm-4.7-flash).
# WORKERS_AI_MODEL="@cf/zai-org/glm-4.7-flash"

# Recall CLI (a local script; these are read from your shell, never by the Worker).
# Local only: GEMINI_API_KEY (above), CF_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.
# CF_ACCOUNT_ID=""
# CLOUDFLARE_API_TOKEN=""
# Self-imposed call budget. Set these at or below the limits shown in AI Studio for the pinned model.
GEMINI_DAILY_LIMIT="50"
GEMINI_PER_MINUTE="10"
# "off" disables grounded search for lineup URLs when no source found anything.
# Search grounding needs billing on the Gemini project; unbilled keys get 429.
GEMINI_SEARCH_DISCOVERY="on"

# APP_URL: The URL where this applet is hosted.
# AI Studio automatically injects this at runtime with the Cloud Run service URL.
APP_URL="MY_APP_URL"

# Contact address sent in the User-Agent (MusicBrainz requires one).
CONTACT_EMAIL="you@example.com"

# Clashfinder (https://clashfinder.com/pages/api/): free account. Either set a
# ready-made public key, or the private key plus the hash format from the API page.
CLASHFINDER_USERNAME=""
CLASHFINDER_PUBLIC_KEY=""
CLASHFINDER_PRIVATE_KEY=""
CLASHFINDER_HASH_FORMAT="{username}{privateKey}"

# Ticketmaster Discovery API (https://developer.ticketmaster.com): free key, 5,000 calls/day.
# Used for event details (stage 1) and lineups (stage 2).
TICKETMASTER_API_KEY=""

# setlist.fm API (https://api.setlist.fm): free non-commercial key. Finds past
# shows by artist and date (stage 1) and confirms who performed (stage 2).
SETLISTFM_API_KEY=""

# Brave Search API (https://brave.com/search/api/): web search for lineup pages
# when no source lists an event. Preferred over Gemini grounded search.
BRAVE_SEARCH_API_KEY=""

# Email import: a long random string. Whoever posts ticket emails to
# /api/imports/email sends it as "Authorization: Bearer <token>". Unset, email
# import is off. Needs supabase/migrations/0004_email_imports.sql on Supabase.
IMPORT_TOKEN=""

# Check email: a Google Cloud OAuth web client (Gmail API on, gmail.readonly
# scope, redirect URI <APP_URL>/api/gmail/callback, published "In production").
# Unset, the Check email button is hidden. Needs 0006_app_settings.sql.
# The same client signs in to Google Sheets for the Table's sheet sync; turn
# on the Google Sheets API in the same project.
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
# Multi-user Sheets: 32 random bytes in base64 (openssl rand -base64 32) seals each member's Google token.
SHEETS_TOKEN_ENC_KEY=""
# Google file picker for members choosing an existing sheet (public key; project number).
GOOGLE_PICKER_API_KEY=""
GOOGLE_APP_ID=""
# The site's address, for Google's redirect (defaults to the request's host).
APP_URL="http://localhost:3000"

# SUPABASE_URL: URL of your Supabase PostgreSQL project. Apply
# supabase/migrations/0002_source_first_lineups.sql and 0003_event_log.sql
# before first use.
SUPABASE_URL="https://your-project.supabase.co"

# SUPABASE_SERVICE_ROLE_KEY: Service role key for backend database access and migrations
SUPABASE_SERVICE_ROLE_KEY="your-service-role-key"

# Lineup store: unset = Supabase when configured, else a local file store.
# "file" forces the local store; DATA_DIR sets where it lives (default ./data).
LINEUP_STORE=""
DATA_DIR=""

# Who may use /api. Unless MULTI_USER="on", only the Access sign-in in OWNER_EMAIL
# gets in. Missing settings close /api (503), so both ACCESS_* values are needed.
OWNER_EMAIL=""
# Local development only: "on" lets this machine use /api from the Node dev server
# with no Access sign-in. Ignored in production; the server listens on 127.0.0.1 only.
LOCAL_DEV_OWNER=""

# Multi-user (off unless MULTI_USER="on"; needs migrations 0017 and 0018 first,
# and ACCESS_TEAM_DOMAIN / ACCESS_AUD). SUPABASE_ANON_KEY and SUPABASE_JWT_SECRET
# are in Supabase > Project Settings > API. See ARCHITECTURE.md, "Multi-user".
MULTI_USER=""
SUPABASE_ANON_KEY=""
SUPABASE_JWT_SECRET=""
# Gemini calls a day per member, and calls kept back for the owner (0 = no limit).
# Recommended with MULTI_USER=on: 5 interactive calls per member, 20 kept for the owner.
GEMINI_USER_DAILY="5"
GEMINI_OWNER_RESERVE="20"
# Background (backfill) calls a day per member. Recommended with MULTI_USER=on: 3.
GEMINI_USER_BACKFILL_DAILY="3"

# Keep Ticketmaster responses for 24 hours (shared by all members). Brave is never cached.
# SOURCE_CACHE=on

# Email notifications (Resend REST API, optional): invite emails, approval/welcome
# emails, and a max-1-daily access request digest for the owner. Without
# RESEND_API_KEY, email sending is skipped.
RESEND_API_KEY=""
EMAIL_FROM="StubSets <notifications@mail.charliechonguyen.com>"
EMAIL_UNSUBSCRIBE_SECRET=""
```

## .agents/rules/free-tier-budgets.md
```
# Rule: Dual Free-Tier Budget (Cloudflare Workers Free + Supabase Free)

This app stays on **Cloudflare Workers Free** (45 subrequests, ~10 ms CPU/request) and **Supabase Free** (5 GB/month uncached PostgREST egress — Supabase Cached Egress does not apply to `/rest/v1/*`). Never trade one limit away to satisfy the other; optimize for user speed and comfort within both.

1. **No `SELECT *` on fat-JSONB tables in list, poll, or cron paths:** Never select `lookup_jobs.candidate`, `performances.sources`, `source_documents.body`, or full `email_imports.data` unless rendering that specific detail/review screen. Use slim projections (`getJobSummaries`, `getEditionHeaders`, `dueJobs`).
2. **No `list*().find()` / `list*().filter()` by ID or key:** Never download an entire table (`review_queue`, `artist_genres`, `canonical_artists`, `email_imports`, `event_editions`) just to match one ID, one event, or a small key set in JS. Filter by PK or `.in(...)` in SQL (`listArtistGenresByKeys`, `getEditionHeader`, etc.).
3. **Header-only edition writes:** Any `writeEdition()` call that only updates edition metadata (format, venue, city, name, series, weather, cancelled, status) MUST pass `headerOnly: true` (and read via `getEditionHeader`) so it skips reading, deleting, and re-inserting `performances`. This saves **both** 4 Cloudflare subrequests per edition and megabytes of Supabase egress, making bulk tools 2–3× faster for the user.
4. **Preview once, apply by target IDs:** When a bulk tool splits work across multiple HTTP requests to stay inside Cloudflare's 45-subrequest cap, **preview once**, pass the batch's exact target IDs per apply request, and read only those IDs (`getEditionHeaders(batchIds)`). Never re-scan `listEditionHeaders(5000)` or `listSeries(1000)` on every round of a multi-round browser loop.
5. **No per-item UI refetch storms or fat-row polling:** Bulk UI loops must patch local state or refresh parent state **once after the batch finishes**, never on every iteration. Polling endpoints (`/api/events/poll`, canonical lookups poll) must return only status/IDs, never `candidate` JSONB.
6. **Prove both budgets in CI:** Every new bulk tool, import path, or high-frequency list route must be covered by a `prodSupabase()` test (`tests/bulkBudgetReal.test.ts`, `tests/importBudgetReal.test.ts`, or `tests/egressReduction.test.ts`) asserting **both** subrequests (`used <= 41..45`) and bytes read (`bytesRead.n <= ceiling`), and must pass the static egress ratchets in `tests/egressReduction.test.ts`.
```

## docs/architecture/13-api.md
```
# API

Part of [ARCHITECTURE.md](../../ARCHITECTURE.md).


| Method and path | Purpose |
| --- | --- |
| `GET /api/events` | Your events, newest first, plus a summary of each one's lineup lookup and the size of each confirmed lineup (`editions`) |
| `POST /api/events` | Save one typed line as an event (`{ text, editionId?, weekend? }`). With `editionId` (a tapped canonical edition) or an unambiguous Option 3B fast-Enter series match, the event is copied from that edition (`series`, `region`, `country`, `weekends`/Weekend N dates when known, venue, city; missing edition place resolves from attached festival series `Edition ?? Series`) and linked to its lineup; 404 if an explicit `editionId` is missing or not confirmed. Multi-match Option 3B returns disambiguation candidates without linking. Linked events skip research |
| `GET /api/editions/suggest?q=` | Up to 5 confirmed editions matching typed words across edition `name`, series `name`, `brand` and `aliases` (`{ editions: EditionSuggestion[] }`, `q` under 2 letters gives `[]`, debounced >=300ms on the client); single-weekend editions already logged are excluded while multi-weekend editions remain re-selectable |
| `GET /api/events/:id` | The event with its lineup job, confirmed edition and acts suggested from its name |
| `PATCH /api/events/:id`, `DELETE /api/events/:id` | Edit or delete an event |
| `GET /api/manage/canonical/format-fill`, `POST /api/manage/canonical/format-fill` | Owner. Fill Formats: preview the code-rule guesses for editions with an empty Format, then apply up to 4 per request (`{ editionIds }`), logged under `system:format-guess` and undoable |
| `POST /api/canon/review/:id/accept-format` | Owner. Accepts one `format_suggestion` (quoted page wording or a member's pick): the Format replaces the edition's, house rules are added, written through `writeEdition` and undoable; the item closes as resolved |
| `POST /api/events/:id/format` | Set the linked edition's shared Format and house rules (`{ format?, houseRules? }`, keys from `src/shared/formats.ts`). The owner writes; a member fills an empty Format or gets `{ proposed: true }` (a `format_suggestion` review item) |
| `POST /api/events/:id/details` | Run stage 1 research; `{ useGemini: true }` also has Gemini read the pages found (Check details, then "Deep search with AI"). Canonical editions also research multi-weekend dates (`researchEditionFacts`) |
| `POST /api/events/:id/details/pick` | Pick a suggestion (`{ candidateId }`) or dismiss them (`{}`) |
| `POST /api/events/:id/lineup` | Start stage 2 for the event (`{ lineupUrl? }`) |
| `POST /api/events/:id/lineup/paste` | Stage 2 from a set-times page the owner pasted (`{ url, text }`, owner only; the event needs a full date). Runs only the `pasted` source; the link is never requested |
| `POST /api/events/lineups` | Queue stage 2 for up to 5 events per request (`{ ids }`; Fill gaps sends up to 50 in chunks); skips events with a confirmed lineup, a lookup that is not `failed`, or no date. Jobs are not kicked: the worker or the Cloudflare cron runs them one at a time |
| `GET /api/events/:id/name-artists` | Parts of the event's name that MusicBrainz knows as artists, as suggestions |
| `POST /api/events/name-artists` | The suggestions from `GET /api/events/:id` for up to 500 events (`{ ids }`), from stored data only (`storedNameSuggestions`); returns `{ suggestions: { [eventId]: [...] } }` |
| `POST /api/events/:id/weather` | Look up the weather on the event's days; returns `{ event, note? }`, with a note saying why when there is none |
| `POST /api/imports/email` | Read ticket emails into review rows (needs `IMPORT_TOKEN`); returns counts read, unreadable, ignored and changed |
| `GET /api/imports` | Review rows from your email, newest first |
| `POST /api/imports/add` | Add the ticked rows as events (`{ ids }`); rows already in your log are not added again, and rows still ahead are added as upcoming (`attendance: 'planned'`) |
| `POST /api/imports/merge` | Merge a row into an event you entered (`{ id, eventId }`): fills only the event's empty date, venue, city and price from the email and links the row; returns `{ event, import, filled, kept }` |
| `GET /api/imports/facts/:eventId` | Ticket facts for one event's ticket stub, from the email import it came from or was merged into: `{ facts: { seller?, orderLast4?, tickets? } \| null }`. Never the total, price, names or messages |
| `POST /api/imports/unmerge` | Undo a merge (`{ id }`): clears the fields it filled that still hold the email's value and puts the row back on the list |
| `POST /api/imports/skip` | Leave rows out: not attended or not a show (`{ ids }`), or put them back (`{ ids, restore: true }`) |
| `GET /api/imports/scan` | Check email: whether it is set up and Gmail connected, the account, and how far mail has been read |
| `POST /api/imports/scan` | Read the next few new ticket emails into review rows; returns counts read, remaining and added (409 when Gmail needs connecting) |
| `GET /api/gmail/connect`, `GET /api/gmail/callback` | Connect Gmail (Google sign-in, read-only); the callback also finishes the Google Sheets sign-in |
| `GET /api/sheets` | Google Sheets sync: whether it is set up and signed in, the account, and the linked sheet |
| `GET /api/sheets/connect` | Sign in to Google Sheets |
| `POST /api/sheets/link` | Link a sheet (`{ url }`) or make a new one (`{ create: true }`) |
| `POST /api/sheets/unlink`, `POST /api/sheets/disconnect` | Unlink the sheet, or sign out |
| `GET /api/sheets/values` | The linked tab's cells (unformatted), their `version`, and the rows last written there (`base`) |
| `PUT /api/sheets/values` | Replace the tab with `{ rows, version }` and keep the rows as the next base; 409 when the tab changed since that version |
| `GET /api/places/cities?q=` | City suggestions as `City, ST` (Open-Meteo geocoding, cached in memory) |
| `GET /api/places/guess?city=&region=&country=` | The state and country of a stored city when one place clearly fits (`placeGuess`): `{ guess: { city, region, country, label, places } \| null, note? }`. Never saved here |
| `GET /api/places/point?city=&country=` | Where a stored city is, for the map: `{ lat, lon, match }` where `match` is `exact` (the state or country you wrote matched) or `name` (the biggest place by that name); `null` when a state or country you wrote matches nothing (Open-Meteo geocoding, `cityPoint`, cached in memory) |
| `GET /api/artist-genres` | Stored artist genres, whether a genre map has been uploaded, every genre you can pick, whether a CSV upload can be undone, the genre vocabulary, the taxonomy and the genre map (`{ genres, hasMap, known, csvUndo, vocabulary, levels, relations, map }`; `csvUndo` is `{ at, count }` or `null`; `levels` are the families and macros, `relations` every link). The owner also gets `vocabularyChanges` and `collisions`; a member never does |
| `GET /api/artist-genres/csv/export` | The acts you can give genres as a CSV download (UTF-8 with BOM, `artists-and-genres-YYYY-MM-DD.csv`) |
| `POST /api/artist-genres/csv/preview` | Checks an edited CSV's rows (`{ rows: [{ line, name, mbid, newGenres, stamp }] }`, up to 5,000 rows with new genres); saves nothing; returns `{ changes, skipped }` |
| `POST /api/artist-genres/csv/apply` | Saves the matched, not-stale rows (`{ rows, overwrite: [keys] }`) and records the undo for this upload; returns `{ saved, skipped, batchId }` |
| `POST /api/artist-genres/csv/undo` | Puts back the latest CSV upload; rows edited since are left alone; returns `{ restored, leftAlone }` (400 when there is no upload to undo) |
| `POST /api/artist-genres/music-story` | Upload music-story's `artist_genres.json` (up to 25 MB): keeps its genre map and the genres of acts you saw; returns `{ matched, seen, inFile, mapTags }` |
| `PUT /api/artist-genres/:key` | Your own genres for a seen act (`{ styles }`, up to 10, 60 characters each), or `{ reset: true }` to drop them; returns `{ row }` |
| `POST /api/artist-genres/musicbrainz` | MusicBrainz genres for up to 5 seen acts (`{ keys }`), read through the genre map; returns `{ genres }` (400 before a genre map is uploaded) |
| `POST /api/artist-genres/vocabulary/:operation` | Owner only (a member gets 403, "Only the owner changes the genre list."). One genre change through `genre_vocabulary_write`. Body by operation: `create` (`name`, `parent`), `rename` (`genre`, `name`), `alias-add` and `alias-remove` (`genre`, `alias`), `parent` (`genre`, `parent`), `family` (`genre`, `family`), `umbrella-add` and `umbrella-remove` (`genre`, `umbrella`), `spelling` (`key`, `spelling`), `relation-add` (`source`, `target`, `type`, `weight`), `relation-remove` (`source`, `target`, `type`), `relation-weight` (`source`, `target`, `type`, `weight`), `merge-preview` (`drop`, `keep`) and `merge` (`drop`, `keep`). Returns `{ change }` (`merge-preview` returns `{ plan }`, `merge` returns `{ plan, change }`); an unknown operation is 404 |
| `POST /api/artist-genres/vocabulary/undo/:id` | Owner only. Undoes one vocabulary change in `genre_changes`; refused when those genres changed since. Returns `{ change }` |
| `POST /api/artist-genres/vocabulary/csv/preview` | Owner only. Checks a genre file (`{ rows }`, one row per genre with `genre`, `group`, `otherSpellings` and, for a tree, `family`, `macro`, `tier`, `secondaryFamilies`); saves nothing; returns `{ preview }` |
| `POST /api/artist-genres/vocabulary/csv/apply` | Owner only. Applies the same rows when the preview has no errors, as one logged change (`taxonomy-import` for a tree, else `create`). Returns `{ preview, change }`; `change` is `null` when nothing differs |
| `POST /api/artist-genres/relations/csv/preview` | Owner only. Checks a links file (`{ rows }`, each with `source`, `target`, `type`, `weight`, `origin`); saves nothing; returns `{ preview }` |
| `POST /api/artist-genres/relations/csv/apply` | Owner only. Replaces the stored links of each (type, origin) pair in the file and logs one `relations-import`. Returns `{ preview, change }`; `change` is `null` when nothing differs |
| `GET /api/lineup/status` | Store kind, which sources are configured, the call quota and a `reader` block (omitted when no reader is configured). Everyone gets `provider`, `model`, `thinkingLevel`, `enabled`, `breaker` (`open`, `until`, `failures`), `callsToday` and `callsMonth`. The owner also gets `spendTodayUsd`, `spendMonthUsd`, `caps` (day and month dollars, calls per job, input chars, output tokens), `logWriteFailuresToday` and `recent` (the last 20 `ai_calls` rows, with no page text). There are no recall routes: recall is a local CLI that never runs in the app |
| `POST /api/lookups` | Start a lookup without an event (kept for scripts); returns the job (already `needs_review` on a cache hit) |
| `GET /api/lookups`, `GET /api/lookups/:id` | Job list and detail with log and candidate lineup |
| `GET /api/lookups/reader-refresh`, `POST /api/lookups/reader-refresh` | Owner only. One-time Muse refresh (`docs/specs/muse-free-week.md`): GET returns counts, progress of queued refresh jobs and past Deep searches; POST queues the next 8 refresh jobs and returns `remaining` (409 unless Muse is live) |
| `GET /api/manage/canonical/lookups` | Owner only. Recent jobs with no saved event, newest first (the Global archive's Lookups list) |
| `GET /api/manage/canonical/editions` | Owner only. Lean edition headers (`getEditionHeaders`, `{ editions, total, hasMore }`) filtered by search/status without loading full act lists; includes `seriesKind` and resolved place fields. Optional paging: `offset` (default 0), `limit` (1 to 50 when given; without it the first 200 as before), `sort` (`recent` default, `az`, `za`); the response adds `offset`. `total` counts all matches before paging |
| `GET /api/manage/canonical/editions/:id` | Owner only. One edition as a record via `edition_lineup_facts` SQL RPC: its facts (`seriesSlug`, `seriesKind`, `brand`, `region`, `weekends`, etc.; missing edition place resolves from attached festival series `Edition ?? Series`), and its acts with billing, B2B, set, days, stages, set times and sources (`{ edition }`) |
| `PATCH /api/manage/canonical/editions/:id/facts` | Owner only. Edit name, `startDate`, `endDate`, `venue`, `city`, `region`, `weekends`, `seriesSlug` with a required `sourceNote` (400 without one, 404 for no such edition). A blank fact is stored as null. Writes `event_editions` only (`{ edition }`) |
| `POST /api/manage/canonical/editions/:id/merge` | Owner only. Merge this edition into a target edition (`mergeCanonicalEditions`), with optional `"Combine dates into Weekend 1 & Weekend 2"` preserving `logged_events.weekend` |
| `GET /api/manage/canonical/series` | Owner only. List canonical `event_series` summaries (`SeriesSummary[]`) with `kind` (`'festival' | 'tour'`). With no `limit` it returns up to 5,000 (`limit` caps there too); the response adds `total` (the number of series returned) |
| `POST /api/manage/canonical/series` | Owner only. Create a canonical series (`name`, `kind` (`'festival' | 'tour'`, default `'festival'`), `brand`, `aliases`, `city`, `region`, `country`; place null for tours) |
| `PATCH /api/manage/canonical/series/:slug` | Owner only. Edit a canonical series (`name`, `kind`, `brand`, `aliases`, `city`, `region`, `country`; switching to tour clears place), or attach/detach editions (`seriesSlug`) |
| `POST /api/manage/canonical/series/:slug/merge` | Owner only. Merge source canonical series into target (`merge_canonical_series`), moving editions and absorbing aliases |
| `POST /api/manage/canonical/confirm` | Owner only. Merge an edition into the catalog. Without `apply: true` it returns the merge diff only (`{ applied: false, diff }`); with it, it writes (Edit lineup sends the preview first) |
| `PATCH /api/manage/canonical/artists/:key` | Owner only. Rename a catalog artist (`name`); its old name becomes an AKA |
| `POST /api/manage/canonical/artists/:key/merge` | Owner only. Merge this artist into `into` (an artist key); the target's MBID wins, else the source's |
| `POST /api/manage/canonical/artists/:key/aliases` | Owner only. Add an AKA (`name`) |
| `DELETE /api/manage/canonical/artists/:key/aliases?name=` | Owner only. Remove an AKA |
| `POST /api/manage/canonical/artist-cleanup/preview` | Owner only. Dry-run preview of a 15-column artist entity cleanup CSV (`canonical_artist_cleanup(..., p_dry_run => true)`, migration 0061) |
| `POST /api/manage/canonical/artist-cleanup/apply` | Owner only. Single-transaction apply of a 15-column artist entity cleanup CSV (`canonical_artist_cleanup(..., p_dry_run => false)`, migration 0061) |
| `GET /api/manage/canonical/same-artist` | Owner only. "Same artist?" list: MusicBrainz ID clashes (`artist_id_collisions`), near-miss names and " x " names whose halves are stored, minus pairs in `artist_not_same` and pairs whose artists hold different MusicBrainz or Spotify IDs (migration 0074, docs/specs/artist-data-hygiene.md) |
| `POST /api/manage/canonical/same-artist/merge` | Owner only. `{from, into}`: one `merge_duplicate` row through `canonical_artist_cleanup` (keeps the old spelling as an alias); 409 with the reason when the cleanup cannot resolve it |
| `POST /api/manage/canonical/same-artist/split` | Owner only. `{key}`: splits an " x " name into its halves as a b2b (`split_multi_artist`; halves not stored yet are added) |
| `POST /api/manage/canonical/same-artist/different` | Owner only. `{kind, keys}`: remembers the pair (or the combined act with each half) in `artist_not_same` so it never comes back |
| `POST /api/lookups/:id/run` | Retry now |
| `POST /api/lookups/:id/stop` | Owner only: stop a queued or waiting lookup (it becomes `failed`, "Stopped by you."); Retry still works |
| `POST /api/lookups/:id/confirm` | Save the reviewed lineup and learning data, and the event's seen acts |
| `GET /api/manage/brands` | Owner only. Brands with `seriesCount`, `editionCount` and `series` (each series' `slug`, `name` and shared `editions`, newest first: `id`, `name`, `year`, `startDate`, `status`) for each (`{ brands }`). The Brands tab lists them as links, folded per brand (docs/specs/brand-links.md) |
| `PATCH /api/manage/brands/:id` | Owner only. Rename a brand (`{ name }`); its old name stays as an alias. Returns the change, which can be undone |
| `PATCH /api/manage/brands/:id/organization` | Owner only. Set the brand's organization (`{ organizationId }`, or null to detach) |
| `POST /api/manage/brands/merge` | Owner only. Merge a brand into another (`{ sourceId, targetId }`): moves its series and aliases |
| `POST /api/manage/brands/history/:id/undo` | Owner only. Undo a brand change, if nothing has changed since |
| `POST /api/manage/canonical/editions/:id/find-lineup` | Owner only. Start a Clashfinder lookup for a festival edition with no acts (`{ job }`, 201). Uses the series' stored Clashfinder slug for the year when there is one, unless `{ lineupUrl }` gives a page. The result waits in Lookups for review |
| `POST /api/manage/canonical/editions/:id/paste-sets` | Owner only. Set times pasted with their page link (`{ url, text }`, docs/specs/pasted-set-times.md) for any edition with a full date. Runs only the `pasted` source, keeps the edition's acts, and the result waits in Lookups for review |
| `GET /api/editions` | Confirmed and draft editions |

## Tour import (owner only)

- `POST /api/manage/canonical/tours/import/dry-run`: body `{ csv, seriesSlug | null, seriesName, primaryArtists }`. Parses and classifies every row. Changes nothing. Returns the row outcomes, name check list, new artists and venues, and warnings.
- `POST /api/manage/canonical/tours/import/commit`: body as above plus `batchId`, `filename`, `lines` (up to 10 file line numbers per request), and `decisions` (`moves` for D4 choices, `picks` for candidate editions, `names` for artist check-list answers). The server re-reads the file and re-runs the dry run, then commits the chosen rows through `writeEdition` and one `tour_commit` call. Send the same `batchId` for every chunk of one file. A re-upload adds nothing.

Both routes return 400 for an input problem (bad file, missing column, bad role) and 403 for a non-owner.

## Festivals import (owner only)

Many festivals in one file, with brand and organizer (docs/specs/festivals-import.md). Every write is logged in `festival_import_batches` and `festival_import_changes` (migration 0078).

- `POST /api/manage/festivals-import/dry-run`: body `{ csv, filename }`. Groups rows by festival and city, matches organizers, brands and series, and lists fills, conflicts and row outcomes. Changes nothing.
- `POST /api/manage/festivals-import/commit`: body `{ csv, filename, batchId | null, lines, decisions }`. At most 10 file lines per request. `decisions` holds `ticks` (conflict keys where the file value wins), `picks` and `sameEvent` (edition choices by line), `moves` and `names`. The first chunk starts a batch and returns its `batchId`; send it with every later chunk. Rows the request budget did not reach come back in `pendingLines`. Re-sending a chunk adds nothing.
- `GET /api/manage/festivals-import/batches`: imports, newest first, with counts only.
- `POST /api/manage/festivals-import/batches/:id/undo`: body `{ after }`. Takes back up to 10 changes, newest first. Send `next` back as `after` until it is null. Anything changed since is kept and listed in `kept`; organizers the file made stay (shared organizer records are never deleted) and are listed in `organizersLeft`.

The routes return 400 for an input problem, 403 for a non-owner, 404 for an unknown batch, 409 for a chunk sent to an undone batch, and 503 when the database is not configured.

### Set types (docs/specs/special-set-types.md)
- `POST /api/events/:id/set` `{ artistKey, slotId?, set }`: an act's set type on the linked edition. Owner writes or clears; a member fills an empty set, otherwise `{ personal: true }` and the pick stays on their seen act. Logged and undoable (`actSet` change).
- `GET /api/manage/canonical/set-notes` (owner): shared acts whose set note names no set type. `POST /api/manage/canonical/set-notes/fix` `{ editionId, artistKey, slotId?, fix: 'clear' | 'show' }` (owner): clears the note or keeps it as `presents <name>`.
```

## docs/architecture/16-hosting.md
```
# Hosting

Part of [ARCHITECTURE.md](../../ARCHITECTURE.md).

Deploy: a merge to `main` is meant to start a Cloudflare Workers Build for `stubsets` (check run "Workers Builds: stubsets"). A build that fails within a second has not run the app's build.


The `/api` routes live in `src/server/app.ts` and take a `JobRunner` that starts a job without waiting for it. Two hosts wire them up:

| | Node (`server.ts`, `npm run dev`) | Cloudflare Worker (`worker/index.ts`, `wrangler.jsonc`) |
| --- | --- | --- |
| Frontend | Vite middleware in dev, `dist/` in production (pages: the marketing page, the app and the demo, see Public pages) | Workers static assets from `dist/`, unknown addresses get `404.html`; the Worker runs for `/`, the app page, `/demo`, `/robots.txt`, `/sitemap.xml`, `/api/*` and the share page (`/s`, `/s/*`, `/S`, `/S/*`), and hands the pages it lets through to the static assets (`ASSETS`)
| API | Express | The same Express app, through `handleAsNodeRequest` from `cloudflare:node` (`nodejs_compat`) |
| Starting a job | `LookupWorker.kick` runs it in-process | A message on the `concert-tracker-lookups` Queue |
| Due and parked jobs | `setInterval` every 20 s | Cron Trigger every 15 minutes (`*/15 * * * *`) sends `dueJobs` to the Queue; heavy maintenance sweeps run once daily on staggered 15-minute UTC slots (`requeueFailedResolveArtists` at `04:00`, `dedupeProvisionalEditions` + `runMemberBackfill` at `04:15`, `runCanonBackfill` at `04:45`, `recheckProvisionalEditions` at `05:00`, `runAutoLink` at `05:15`, `enqueuePortraitResolution` at `05:45`), and `runResearchBackfill` runs hourly at `:30` after checking `listPendingResearchUserIds()` inside `try/catch`. |
| Store | Supabase, or the file store | Supabase only (`createStore({ requireSupabase: true })` constructs `withEntityLinks(new SupabaseLineupStore(client))` directly on cold starts without the 3 startup schema probes) |
| Config | `.env` | `vars` in `wrangler.jsonc` (`placement: smart`, `SUBREQUEST_LIMIT: 45`: Workers Free allows 50 subrequests per request, and 5 are left for calls the counter does not see, such as the Access key fetch and cold-start setup. Raise it only on a paid plan) plus `wrangler secret put` |

Workers Builds (the GitHub-connected build) deploys pull requests with `wrangler preview`, which reads the `previews` block in `wrangler.jsonc`. Previews get the plain settings but no secrets, so their API answers "not configured" and they never touch the Supabase data or start jobs.

The queue consumer runs one message at a time (`max_concurrency: 1`), so the per-host spacing in `http.ts` still holds; the spacing lives in memory, so it is per isolate rather than global. Each queue message runs one step of a job (`runJob` with `oneStep`: one stage, or one page of extraction), saves it back to `queued` and sends the next message, so one invocation stays within the subrequest and CPU limits; running a whole lookup in one invocation went past 50 subrequests after three pages. Duplicate queue messages are harmless because `runJob` skips a job that is no longer `queued` or `waiting_quota`. If an unhandled failure occurs during queue message processing, the queue consumer catches it per-message, logs the redacted error (`redactSecrets`), and retries with a backoff delay (`message.retry({ delaySeconds: 60 })`) without marking the job failed, preserving `runJob`'s 3-attempt backoff. A run cut off anyway leaves the job `running`; after 10 minutes without a save (`STALE_RUN_MS`, `isStaleRun` in `store/types.ts` — intentionally longer than a single stage's subrequest limit to ensure slow external responses or retry delays are not prematurely reaped) `dueJobs` returns it and it resumes from its last saved step, without repeating pages already read. MusicBrainz artist resolution handles 20 artists per run for the same reason. While a job is between steps the UI still shows it as looking through sources. The event panel's lineup card (`LineupProgress`) draws the five steps (Find sources, Read pages, Search for more, Merge and cite, Your review) with `Stepper`, from `lineupSteps` in `src/services/lineupProgress.ts`: each step is done, running, paused (a quota wait, with "Continues on its own after …" and Try now), failed, ready for you, or not started, and each state is also written out in words. A polite live region announces the step. The card says you can close it; the job keeps going.

Each Worker request may make at most 50 subrequests on Workers Free, and every Supabase call is one. Because Supabase Free also caps uncached PostgREST egress at 5 GB/month (Supabase Cached Egress only applies to public Storage buckets, not `/rest/v1/*`), both limits are guarded together: production-sized tests (`tests/bulkBudgetReal.test.ts`, `tests/importBudgetReal.test.ts`) assert both subrequest ceilings (`<= 41..45`) and `bytesRead` ceilings, static ratchets in `tests/egressReduction.test.ts` block new `SELECT *` queries on `lookup_jobs`/`source_documents` and new full-table `list().find()`/`filter()` scans, and `.agents/rules/free-tier-budgets.md` + `.claude/project-rules.md` encode the dual-budget rules. If Supabase returns HTTP `402` (monthly egress cap reached), `countingFetch` (`src/server/lineup/budget.ts`) trips a 60-second per-isolate circuit breaker (`DatabaseQuotaExceeded`), `src/server/app.ts` answers `/api/*` (except `/api/health`) with `503` (`code: 'db_quota_exceeded'`, `Cache-Control: private, max-age=300`), and `src/Boot.tsx` caches that state in `sessionStorage` for 5 minutes while displaying a maintenance notice with a "Back to StubSets home" button (never swapping in sample data).

So a request never makes store calls in proportion to a lineup's or a list's size: confirming a lineup gathers its corrections, source stats, blocklist entries, aliases and artists and saves each kind in one call (`addCorrections`, `bumpSourceStats`, `bumpBlocklist`, `putAliases`, `ensureArtists`; a stats or blocklist bump is one read and one write), `upsertEdition` adds missing artists in one upsert, adding email imports saves the events with one `putEvents`, bulk name suggestions and `GET /api/canon/lineup-offers` read linked editions in one batched `getEditions` call (never N+1 `getEdition`), `POST /api/events/lineups` takes 5 events per request (Fill gaps sends 50 in chunks), and the tour import check (`dryRunReads` in `src/server/tours/dryRun.ts`) serves edition lists from the loaded catalog and reads every typed venue name (`findVenuesByAliases`) and every edition on a row's date (`getEditions`) in one batch each, so a file's size does not change its request count (`tests/tourDryRun.test.ts` costs a 14-night file). The festivals import check reads organizations only (`listEntities({ kind: 'organization' })`, aliases likewise) and festival series in one slim read (`listFestivalSeries`: no edition counts, no tours), and a save reads only the artists its rows name (`saveCatalogFor`); `tests/importBudgetReal.test.ts` runs the save and check on the real Supabase store with a production-sized catalog. On public door routes (`/`, `/demo`), `isSignedIn` (`src/server/share/door.ts`) returns `false` before calling `verify` when no `CF_Authorization` cookie is present. `tests/pipeline.test.ts` checks that confirming 150 acts makes as many store calls as confirming 5.

## Database backups

Because Supabase Free has no automated backups or PITR, `.github/workflows/supabase-backup.yml` runs a scheduled `pg_dump` (`--schema=public --format=custom --compress=9 --no-owner --no-privileges`) twice weekly on Wednesday and Sunday at `06:15 UTC` (off-peak, after the `04:00–05:45 UTC` Worker maintenance sweeps) and via manual `workflow_dispatch`. It skips transient/cache table data (`lookup_jobs`, `source_response_cache`, `quota_ledger`), verifies the archive with `pg_restore --list`, and uploads to a private Cloudflare R2 bucket (`supabase/stubsets-public-<timestamp>.dump`) using a bucket-scoped write-only R2 token (retention is managed by an R2 Object Lifecycle Rule, e.g. 90 days). Because `pg_dump` transfers uncompressed bytes over Supabase Free's 5 GB/month uncached egress cap, a pre-flight `psql` size check aborts before dumping if the estimated `public` heap+TOAST size exceeds `max_db_mb` (default `100` MB). Required GitHub Secrets: `SUPABASE_BACKUP_DB_URL` (Supabase Session Pooler IPv4 URI), `R2_ACCOUNT_ID`, `R2_BACKUP_BUCKET`, `R2_BACKUP_ACCESS_KEY_ID`, and `R2_BACKUP_SECRET_ACCESS_KEY`. On failure, the workflow opens (or comments on) a single deduplicated `RED: Supabase backup failed` GitHub issue and auto-closes it on the next green run. Restore a full dump with `pg_restore --clean --if-exists --no-owner --no-privileges -d "$DB_URL" backup.dump` (or a single table with `-t <table>`).
```

## src/Boot.tsx
```
import { useEffect, useState } from 'react';
import App from './App';
import { SampleGateProvider } from './components/SampleGate';
import { Button } from './components/ui/Button';
import { PosterHeading } from './components/ui/PosterHeading';
import { PostIt } from './components/ui/PostIt';
import { meApi } from './services/lineupApi';
import { activateSample, startMode, type Start } from './services/sampleMode';
import { nextQuotaResetLabels } from './shared/quotaReset';

const QUOTA_CACHE_KEY = 'stubsets:db_quota_until';
const QUOTA_CACHE_MS = 5 * 60 * 1000;

function readCachedQuotaNotice(): string | null {
  try {
    const raw = window.sessionStorage.getItem(QUOTA_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { until?: number; message?: string };
    if (typeof parsed.until === 'number' && parsed.until > Date.now() && typeof parsed.message === 'string') {
      return parsed.message;
    }
    window.sessionStorage.removeItem(QUOTA_CACHE_KEY);
  } catch {
    // Ignore storage errors (private mode, etc.).
  }
  return null;
}

function writeCachedQuotaNotice(message: string): void {
  try {
    window.sessionStorage.setItem(QUOTA_CACHE_KEY, JSON.stringify({ until: Date.now() + QUOTA_CACHE_MS, message }));
  } catch {
    // Ignore storage errors.
  }
}

function clearCachedQuotaNotice(): void {
  try {
    window.sessionStorage.removeItem(QUOTA_CACHE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

// Decides the mode before the app draws anything: the archive, sample mode, or
// an error screen. The app's first data call is only made after this settles.
type Boot = { phase: 'checking' } | { phase: 'error'; message: string; code?: string } | { phase: 'ready'; start: Start };

export function Boot() {
  const [boot, setBoot] = useState<Boot>({ phase: 'checking' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    const path = window.location.pathname;
    if (path !== '/demo' && path !== '/demo/') {
      const cached = readCachedQuotaNotice();
      if (cached) {
        setBoot({ phase: 'error', message: cached, code: 'db_quota_exceeded' });
        return;
      }
    }
    setBoot({ phase: 'checking' });
    startMode(path, () => meApi.get())
      .then(async (start) => {
        if (start.kind === 'error') {
          if (start.code === 'db_quota_exceeded') writeCachedQuotaNotice(start.message);
          if (live) setBoot({ phase: 'error', message: start.message, code: start.code });
          return;
        }
        clearCachedQuotaNotice();
        if (start.kind === 'sample') await activateSample(start);
        if (live) setBoot({ phase: 'ready', start });
      })
      .catch((err: unknown) => {
        if (live) setBoot({ phase: 'error', message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  if (boot.phase === 'checking') return <p className="p-6 text-sm text-text-muted">Loading…</p>;
  if (boot.phase === 'error') {
    if (boot.code === 'db_quota_exceeded') {
      const reset = nextQuotaResetLabels();
      return (
        <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 px-4 text-text">
          <PosterHeading as={1} size="lg" second="paused.">
            StubSets is temporarily
          </PosterHeading>
          <PostIt tone="paper" title={`Temporarily down until ${reset.short}`}>
            <p>
              Our database hit its monthly bandwidth limit, so StubSets is temporarily down until{' '}
              <strong>{reset.long}</strong>. Your archive and events are safe — nothing has been lost, and sample
              data is never shown in its place. Please return then.
            </p>
          </PostIt>
          <div className="flex flex-wrap gap-3">
            <Button
              variant="primary"
              onClick={() => {
                window.location.href = '/?public=1';
              }}
            >
              Back to StubSets home
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                clearCachedQuotaNotice();
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </Button>
          </div>
        </main>
      );
    }
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 px-4 text-text">
        <h1 className="font-display text-2xl font-normal">The server did not answer.</h1>
        <p className="text-sm text-text-muted">Nothing is shown until it does, so your archive is never swapped for sample data. ({boot.message})</p>
        <div>
          <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      </main>
    );
  }

  return (
    <SampleGateProvider>
      <App initialMe={boot.start.kind === 'member' ? boot.start.me : undefined} />
    </SampleGateProvider>
  );
}
```

# PostgREST, Storage, Realtime & Polling Call Sites

# Worker / Functions / Migrations File List
supabase/migrations/0027_tips_and_milestones.sql
supabase/migrations/0003_event_log.sql
supabase/migrations/0010_event_region.sql
supabase/migrations/0079_group_project_proposals.sql
supabase/migrations/0083_musicbrainz_cache_ttl.sql
supabase/migrations/0056_inferred_billing.sql
supabase/migrations/0008_event_weather.sql
supabase/migrations/0076_portrait_large.sql
supabase/migrations/0007_event_format.sql
supabase/migrations/0040_reader_rpcs.sql
supabase/migrations/0037_canonical_artist_atomic_changes.sql
supabase/migrations/0044_confirmed_to_verified.sql
supabase/migrations/0015_share_links.sql
supabase/migrations/0069_merge_editions_dedupe_solo.sql
supabase/migrations/0071_artist_portraits.sql
supabase/migrations/0041_shared_occurrences.sql
supabase/migrations/0022_cache_ttl_guard.sql
supabase/migrations/0042_merge_editions.sql
supabase/migrations/0082_euro_trash_alter_ego.sql
supabase/migrations/0073_prioritize_portrait_backfill.sql
supabase/migrations/0075_remove_self_b2b_rows.sql
supabase/migrations/0038_ai_calls.sql
supabase/migrations/0026_personal_and_catalog_rls.sql
supabase/migrations/0033_community_counts.sql
supabase/migrations/0023_activity_log.sql
supabase/migrations/0063_genre_taxonomy.sql
supabase/migrations/0064_artist_orbits.sql
supabase/migrations/0059_canonical_genres.sql
supabase/migrations/0030_performance_set.sql
supabase/migrations/0014_entities.sql
supabase/migrations/0074_artist_same_checks.sql
supabase/migrations/0070_dedupe_solo_performances_cleanup.sql
supabase/migrations/0053_series_kind_nullable.sql
supabase/migrations/0028_email_notifications.sql
supabase/migrations/0078_festivals_import.sql
supabase/migrations/0021_owner_entities_copy.sql
supabase/migrations/0048_brand_history.sql
supabase/migrations/0017_members_and_user_id.sql
supabase/migrations/0080_brand_organizers.sql
supabase/migrations/0051_backfill_series_brands.sql
supabase/migrations/0045_canonical_series_brand_weekends.sql
supabase/migrations/0085_performance_guests.sql
supabase/migrations/0043_ingest_traces.sql
supabase/migrations/0047_brands.sql
supabase/migrations/0067_audit_security_and_fk_indexes.sql
supabase/migrations/0039_rls_enable_catalog_and_personal.sql
supabase/migrations/0062_artist_cleanup_universe_fallback.sql
supabase/migrations/0005_billing_and_kind.sql
supabase/migrations/0077_ticket_currency.sql
supabase/migrations/0035_artist_genres_you_source.sql
supabase/migrations/0009_event_series.sql
supabase/migrations/0055_edition_inferences.sql
supabase/migrations/0006_app_settings.sql
supabase/migrations/0002_source_first_lineups.sql
supabase/migrations/0081_edition_format.sql
supabase/migrations/0049_edition_weather.sql
supabase/migrations/0046_series_kind_and_place.sql
supabase/migrations/0034_edition_fact_sources.sql
supabase/migrations/0058_series_levels.sql
supabase/migrations/0012_event_attendance.sql
supabase/migrations/0024_access_requests.sql
supabase/migrations/0013_artist_genres.sql
supabase/migrations/0025_function_lockdown.sql
supabase/migrations/0052_performance_verification.sql
supabase/migrations/0084_edition_cancelled.sql
supabase/migrations/0019_source_response_cache.sql
supabase/migrations/0016_entity_labels.sql
supabase/migrations/0065_tour_ingestion.sql
supabase/migrations/0011_event_weekend.sql
supabase/migrations/0060_genre_vocabulary.sql
supabase/migrations/0057_inference_votes.sql
supabase/migrations/0020_per_member_entities.sql
supabase/migrations/0072_artist_key_guard.sql
supabase/migrations/0004_email_imports.sql
supabase/migrations/0018_user_id_backfill.sql
supabase/migrations/0061_artist_cleanup.sql
supabase/migrations/0066_merge_editions_tour_links.sql
supabase/migrations/0068_backfill_verified_edition_acts.sql
supabase/migrations/0050_lineup_proposals.sql
supabase/migrations/0054_db_perf_rls_and_lineup_flag.sql
supabase/migrations/0029_performance_slots.sql
