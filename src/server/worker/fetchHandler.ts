import { healthStatus } from '../app';
import { redactSecrets } from '../lineup/http';
import { movedHostRedirect } from '../site/publicPaths';
import { handlePortraitAssetRequest, PORTRAITS_ROUTE_PREFIX } from '../portraits/routes';
import type { PortraitStorage } from '../portraits/storage';
import { handleLogoAssetRequest, LOGOS_ROUTE_PREFIX } from '../logos/routes';
import type { LogoStorage } from '../logos/storage';

// Node-importable HTTP request dispatcher for the Cloudflare Worker.
// Runtime-specific bindings (cloudflare:node, HTMLRewriter, R2, ASSETS, Access config)
// are injected by worker/index.ts so every routing branch can be unit-tested in Node.
export interface WorkerFetchDeps {
  movedHostRedirect?: (url: URL, method: string) => Response | null;
  frontDoor: (request: Request) => Promise<Response | null>;
  portraitStorage?: () => PortraitStorage | null;
  logoStorage?: () => LogoStorage | null;
  handlePortraitAsset?: (request: Request) => Promise<Response>;
  handleLogoAsset?: (request: Request) => Promise<Response>;
  isSignedIn: (request: Request) => Promise<boolean>;
  markSignedInHtml: (response: Response) => Response | Promise<Response>;
  assetsFetch: (request: Request) => Promise<Response>;
  healthStatus?: () => { status: string; timestamp: string };
  ensureServer: () => Promise<void>;
  handleNodeApi: (request: Request) => Promise<Response>;
}

export async function handleWorkerFetch(request: Request, deps: WorkerFetchDeps): Promise<Response> {
  // Old addresses forward to stubsets.com before anything else runs.
  const url = new URL(request.url);
  const forwarded = (deps.movedHostRedirect ?? movedHostRedirect)(url, request.method);
  if (forwarded) return forwarded;

  const answered = await deps.frontDoor(request);
  if (answered) return answered;

  const path = url.pathname;
  if (path.startsWith(PORTRAITS_ROUTE_PREFIX)) {
    return deps.handlePortraitAsset
      ? deps.handlePortraitAsset(request)
      : handlePortraitAssetRequest(request, deps.portraitStorage ? deps.portraitStorage() : null);
  }
  if (path.startsWith(LOGOS_ROUTE_PREFIX)) {
    return deps.handleLogoAsset
      ? deps.handleLogoAsset(request)
      : handleLogoAssetRequest(request, deps.logoStorage ? deps.logoStorage() : null);
  }
  if (path === '/demo') {
    // /demo is the app's page in sample mode (no server call on the page itself).
    // A signed-in visitor gets a mark on <html>; the banner then offers "Go to
    // your archive". The page differs by visitor, so it is never cached.
    const appPage = new Request(new URL('/app', request.url), request);
    if (!(await deps.isSignedIn(request))) return deps.assetsFetch(appPage);
    const page = await deps.assetsFetch(appPage);
    const marked = await deps.markSignedInHtml(page);
    const headers = new Headers(marked.headers);
    headers.set('Cache-Control', 'private, no-store');
    headers.append('Vary', 'Cookie');
    return new Response(marked.body, { status: marked.status, headers });
  }
  if (path !== '/api' && !path.startsWith('/api/')) return deps.assetsFetch(request);
  // Health answers even when startup fails: it says only that the server is up.
  if (path === '/api/health' && request.method === 'GET') {
    return Response.json((deps.healthStatus ?? healthStatus)());
  }
  try {
    await deps.ensureServer();
  } catch (err) {
    const message = redactSecrets(err instanceof Error ? err.message : String(err));
    console.error('Startup failed:', message);
    return Response.json({ error: `Server is not configured: ${message}` }, { status: 503 });
  }
  return deps.handleNodeApi(request);
}
