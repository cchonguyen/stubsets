# Festival Logos (spec)

Status: Approved for end-to-end build.

## Goal

Let festival tickets carry authentic festival branding (wordmarks and crests) in both the main ticket body and the top-right ticket stub, managed cleanly through `Manage > Brands` and `Manage > Series` with zero duplication and zero extra per-read subrequests.

## 1. Zero-Duplication Inheritance (`brands` → `event_series`)

- Logo metadata lives on **`brands`** first, with an optional override on **`event_series`**:
  - `logo_key text` — content-hashed base stem or 512px variant key (`logos/<sha256-16>-512.webp`; paired with `-1024.webp`)
  - `logo_width integer` — actual normalized pixel width of the 1024-tier variant (prevents layout shift)
  - `logo_height integer` — actual normalized pixel height of the 1024-tier variant
  - `logo_treatment text check (logo_treatment in ('full_color', 'mono_dark', 'mono_light'))`
- **Read-time resolution:** `effectiveLogo = series.logo ?? brand.logo`, computed inside existing slim joins (`EDITION_HEADER_COLUMNS`, `EDITION_SELECT_WITH_SERIES`, and `get_member_events_bundle`) — **zero extra Supabase queries or Worker subrequests**.
- **Pre-migration backwards compatibility:** Every SQL read and write touching logo columns falls back cleanly when the columns do not exist yet (mirroring `isMissingArtistKeys`).

## 2. Bounding-Box Resizing & Client-Side SVG Rasterization

- Festival logos span from wide 4:1 wordmarks to 1:1 crests and are **never square-cropped**.
- **Client-side SVG rasterization:** Manage UI accepts PNG, WebP, and SVG. SVGs are rasterized **client-side via `<canvas>`** (at 2× high-DPI bounding box, preserving alpha transparency) into PNG/WebP before upload. The server upload endpoint accepts raster PNG/WebP/JPEG only and rejects `image/svg+xml` (XSS and font-rendering safety).
- **Server normalization:** Via `env.IMAGES` with `fit: 'scale-down'` preserving aspect ratio and alpha transparency into two immutable WebP variants:
  - `logos/<sha256-16>-512.webp` (max `512×256` for stub / small cards)
  - `logos/<sha256-16>-1024.webp` (max `1024×512` for ticket hero / watermark)

## 3. 3-Mode `logo_treatment` & Ticket Tinting

- **`full_color`:** Rendered untouched as `<img>` (never CSS-inverted).
- **`mono_dark` / `mono_light`:** Rendered via CSS `mask-image` + `background-color: currentColor` (with `<img>` fallback) so monochrome marks automatically adopt the exact ticket ink color (`--la-text`) across every theme and paper surface (`original`, `hard`, `raffle`, `thermal`, `riso`).

## 4. Immutable R2 Undo Retention & Public Serving

- Stored in the existing `PORTRAITS_BUCKET` R2 binding under the `logos/` prefix (with local disk fallback for Node dev/tests).
- **Immutable retention:** Replacing or removing a logo NEVER deletes the previous R2 object, so undoing a Brand or Series edit in history always restores a working `logo_key` instead of a 404.
- **Public serving:** `/logos/*` is served by the Worker with `Cache-Control: public, max-age=31536000, immutable`, `Access-Control-Allow-Origin: *`, and `X-Content-Type-Options: nosniff`, and is exempted from Cloudflare Access in `frontDoor` / `PUBLIC_PREFIXES` identically to `/portraits/*`.
- **Sample mode isolation:** `/demo` suppresses real catalog logos and renders typography-only festival tickets.

## 5. Manage UI & Ticket Surfaces

- **Manage > Brands & Manage > Series:** Upload, replace, remove, choose `logo_treatment`, preview on 3 live ticket swatches (Dark, Light, Thermal/Riso), and filter by **Missing logo**. Series shows inherited Brand logo clearly and allows overriding or clearing back to Brand default.
- **Event Detail Ticket (`PosterHeader`):** For festival events (`kind === 'festival'` or `format === 'festival' | 'camping_festival'`) with an effective logo (and `!isSampleMode()`), renders a subtle watermark/emblem in the main ticket body right slot and a compact logo mark in the bounded top-right stub slot. Solo/tour concerts never show festival logos.
