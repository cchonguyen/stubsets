-- Re-queue unlocked Spotify portraits that were marked lg_width = 0 under the initial
-- 600 px short-side-only gate so the relaxed non-square gate (long side >= 600 px,
-- short side >= 420 px, aspect ratio <= 1.6) can fetch their 640-tier Spotify images.
update public.canonical_artist_portraits
set lg_width = null
where portrait_status = 'ready'
  and portrait_source = 'spotify'
  and spotify_id is not null
  and not portrait_locked
  and portrait_key_lg is null
  and lg_width = 0;
