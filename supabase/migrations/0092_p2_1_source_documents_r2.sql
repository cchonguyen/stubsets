-- =============================================================================
-- Migration 0092: Pass 2 P2.1 — Offload source_documents.body to Cloudflare R2.
-- Adds nullable r2_key and byte_size columns, allows body to be NULL, and adds
-- a partial index for the self-draining SHA-256-verified R2 backfill cron.
-- Keeps body nullable as a fallback for 1 release before dropping it.
--
-- Safe to run once on live data. Applied by Supabase GitHub integration on merge.
-- =============================================================================

alter table public.source_documents
  add column if not exists r2_key text null,
  add column if not exists byte_size integer null;

alter table public.source_documents
  alter column body drop not null;

-- Partial index for fast self-draining R2 backfill (0 TOAST scanned once drained).
create index if not exists source_documents_pending_r2_idx
  on public.source_documents (fetched_at)
  where r2_key is null and body is not null;
