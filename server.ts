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

function isRemoteSupabaseUrl(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1';
  } catch {
    return false;
  }
}

async function main() {
  const lineupStore = await createStore();
  const skipRemoteDevBg =
    process.env.NODE_ENV !== 'production' &&
    lineupStore.kind === 'supabase' &&
    isRemoteSupabaseUrl(process.env.SUPABASE_URL) &&
    process.env.DEV_REMOTE_BG_WORKERS !== 'on';
  if (!skipRemoteDevBg) {
    await backfillEntities(lineupStore)
      .then(() => backfillVenuePlaces(lineupStore))
      .catch((err) => console.warn('Entity backfill failed:', err instanceof Error ? err.message : err));
  }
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
  if (skipRemoteDevBg) {
    console.log('Dev remote-Supabase guard: skipping startup backfills and 20s LookupWorker poll (set DEV_REMOTE_BG_WORKERS=on to enable, or LINEUP_STORE=file for local dev).');
  } else {
    worker.start();
  }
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
