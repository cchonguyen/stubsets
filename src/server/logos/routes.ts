import {
  contentTypeForLogoKey,
  isValidLogoObjectKey,
  LOGO_CACHE_CONTROL,
  type LogoStorage,
} from './storage';

export const LOGOS_ROUTE_PREFIX = '/logos/';

function notFoundResponse(): Response {
  return new Response('Not Found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

function methodNotAllowedResponse(): Response {
  return new Response('Method Not Allowed', {
    status: 405,
    headers: {
      Allow: 'GET, HEAD',
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

function ifNoneMatchMatches(header: string | null, quotedEtag: string): boolean {
  if (!header) return false;
  for (const part of header.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token === '*') return true;
    if (token === quotedEtag || token === `W/${quotedEtag}`) return true;
  }
  return false;
}

// Same-origin /logos/<key> asset handler shared by Cloudflare Workers (R2) and local Node dev.
export async function handleLogoAssetRequest(
  req: Request,
  storage: LogoStorage | null,
): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return methodNotAllowedResponse();
  }

  let pathname: string;
  try {
    pathname = new URL(req.url).pathname;
  } catch {
    return notFoundResponse();
  }

  if (!pathname.startsWith(LOGOS_ROUTE_PREFIX)) {
    return notFoundResponse();
  }

  const raw = pathname.slice(LOGOS_ROUTE_PREFIX.length);
  const key = raw.startsWith('logos/') ? raw : `logos/${raw}`;
  if (!isValidLogoObjectKey(key)) {
    return notFoundResponse();
  }

  const contentType = contentTypeForLogoKey(key);
  if (!contentType || !storage) {
    return notFoundResponse();
  }

  const obj = await storage.get(key);
  if (!obj) {
    return notFoundResponse();
  }

  const quotedEtag = `"${obj.etag}"`;
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': LOGO_CACHE_CONTROL,
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ETag: quotedEtag,
  });

  if (ifNoneMatchMatches(req.headers.get('if-none-match'), quotedEtag)) {
    return new Response(null, { status: 304, headers });
  }

  headers.set('Content-Length', String(obj.bytes.byteLength));
  if (req.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }

  return new Response(new Uint8Array(obj.bytes), { status: 200, headers });
}
