import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { currentMember } from '../auth/requestScope';
import { BrandError } from '../brands/plan';
import { createSupabaseBrandStore, setBrandLogo, type BrandStore } from '../brands/store';
import { isOwner, saveSeriesLogged } from '../entities/canonicalManage';
import { logServerError } from '../lineup/http';
import type { LineupStore } from '../lineup/store/types';
import type { LogoTreatment } from '../lineup/types';
import { getSupabaseClient } from '../supabase';
import type { PortraitImagesBinding } from '../portraits/resize';
import { LogoUploadError, prepareLogoUpload } from './resize';
import type { LogoStorage } from './storage';

const VALID_TREATMENTS = new Set<LogoTreatment>(['full_color', 'mono_dark', 'mono_light']);

function parseTreatment(raw: unknown): LogoTreatment {
  if (typeof raw === 'string' && VALID_TREATMENTS.has(raw as LogoTreatment)) {
    return raw as LogoTreatment;
  }
  return 'full_color';
}

function decodeBase64Payload(body: Record<string, unknown>): { bytes: Uint8Array; mime?: string } | null {
  const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl.trim() : '';
  if (dataUrl) {
    const m = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!m) throw new LogoUploadError('invalid_image', 'Invalid image data URL.', 400);
    return { bytes: new Uint8Array(Buffer.from(m[2], 'base64')), mime: m[1].trim().toLowerCase() };
  }
  const b64 = typeof body.bytesBase64 === 'string' ? body.bytesBase64.trim() : '';
  if (b64) {
    const mime = typeof body.mime === 'string' ? body.mime.trim().toLowerCase() : undefined;
    return { bytes: new Uint8Array(Buffer.from(b64, 'base64')), mime };
  }
  return null;
}

export interface LogoAdminDeps {
  store: LineupStore;
  brandStore?: () => BrandStore | null;
  logoStorage?: LogoStorage | null;
  images?: PortraitImagesBinding | null;
  now?: () => string;
}

export function logoAdminRouter(deps: LogoAdminDeps): Router {
  const router = Router();
  const { store, logoStorage, images } = deps;
  const now = deps.now ?? (() => new Date().toISOString());
  const resolveBrandStore = (): BrandStore | null => {
    if (deps.brandStore) return deps.brandStore();
    const db = getSupabaseClient();
    return db ? createSupabaseBrandStore(db) : null;
  };

  const ownerOnly = (_req: Request, res: Response, next: NextFunction) => {
    if (!isOwner(currentMember())) {
      res.status(403).json({ error: 'Only the owner can manage festival logos.' });
      return;
    }
    next();
  };

  // Upload or update Brand logo (logged & undoable in brand_history; R2 blobs kept immutable).
  router.post('/manage/canonical/brands/:id/logo', ownerOnly, async (req, res) => {
    try {
      const bStore = resolveBrandStore();
      if (!bStore) return res.status(503).json({ error: 'Brands need the database to be configured.' });
      const brandId = String(req.params.id);
      const brand = await bStore.getBrand(brandId);
      if (!brand) return res.status(404).json({ error: 'Brand not found.' });

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const treatment = parseTreatment(body.treatment ?? brand.logoTreatment);
      const payload = decodeBase64Payload(body);

      let nextLogo = {
        logoKey: brand.logoKey ?? null,
        logoWidth: brand.logoWidth ?? null,
        logoHeight: brand.logoHeight ?? null,
        logoTreatment: treatment as LogoTreatment | null,
      };

      if (payload) {
        if (!logoStorage) return res.status(503).json({ error: 'Logo storage is not configured.' });
        const prepared = await prepareLogoUpload(payload, { images });
        await Promise.all([
          logoStorage.put(prepared.key512, prepared.bytes512, prepared.contentType),
          logoStorage.put(prepared.key1024, prepared.bytes1024, prepared.contentType),
        ]);
        nextLogo = {
          logoKey: prepared.key512,
          logoWidth: prepared.width,
          logoHeight: prepared.height,
          logoTreatment: treatment,
        };
      } else if (!brand.logoKey) {
        return res.status(400).json({ error: 'Upload an image file first.' });
      }

      const history = await setBrandLogo({ store: bStore, newId: () => randomUUID(), at: now }, brandId, nextLogo);
      const updated = await bStore.getBrand(brandId);
      res.json({ brand: updated, historyId: history.id });
    } catch (err) {
      if (err instanceof LogoUploadError) return res.status(err.status).json({ error: err.message, code: err.code });
      if (err instanceof BrandError) return res.status(err.status).json({ error: err.message });
      logServerError('logoAdminRouter.brandUpload', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Remove Brand logo metadata (keeps R2 objects immutable for undo).
  router.delete('/manage/canonical/brands/:id/logo', ownerOnly, async (req, res) => {
    try {
      const bStore = resolveBrandStore();
      if (!bStore) return res.status(503).json({ error: 'Brands need the database to be configured.' });
      const brandId = String(req.params.id);
      const history = await setBrandLogo(
        { store: bStore, newId: () => randomUUID(), at: now },
        brandId,
        { logoKey: null, logoWidth: null, logoHeight: null, logoTreatment: null },
      );
      const updated = await bStore.getBrand(brandId);
      res.json({ brand: updated, historyId: history.id });
    } catch (err) {
      if (err instanceof BrandError) return res.status(err.status).json({ error: err.message });
      logServerError('logoAdminRouter.brandDelete', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Upload or update Series logo override (logged & undoable via saveSeriesLogged; R2 blobs kept immutable).
  router.post('/manage/canonical/series/:slug/logo', ownerOnly, async (req, res) => {
    try {
      const slug = String(req.params.slug);
      const existing = await store.getSeries(slug);
      if (!existing) return res.status(404).json({ error: 'Series not found.' });

      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const treatment = parseTreatment(body.treatment ?? existing.logoTreatment);
      const payload = decodeBase64Payload(body);

      let nextSeries = { ...existing };
      if (payload) {
        if (!logoStorage) return res.status(503).json({ error: 'Logo storage is not configured.' });
        const prepared = await prepareLogoUpload(payload, { images });
        await Promise.all([
          logoStorage.put(prepared.key512, prepared.bytes512, prepared.contentType),
          logoStorage.put(prepared.key1024, prepared.bytes1024, prepared.contentType),
        ]);
        nextSeries = {
          ...existing,
          logoKey: prepared.key512,
          logoWidth: prepared.width,
          logoHeight: prepared.height,
          logoTreatment: treatment,
        };
      } else if (existing.logoKey) {
        nextSeries = { ...existing, logoTreatment: treatment };
      } else {
        return res.status(400).json({ error: 'Upload an image file first.' });
      }

      const entry = await saveSeriesLogged(store, existing, nextSeries, now());
      const updated = (await store.getSeries(slug)) ?? nextSeries;
      res.json({ series: updated, historyId: entry?.id ?? null });
    } catch (err) {
      if (err instanceof LogoUploadError) return res.status(err.status).json({ error: err.message, code: err.code });
      logServerError('logoAdminRouter.seriesUpload', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Clear Series logo override (reverts to Brand default; keeps R2 objects immutable for undo).
  router.delete('/manage/canonical/series/:slug/logo', ownerOnly, async (req, res) => {
    try {
      const slug = String(req.params.slug);
      const existing = await store.getSeries(slug);
      if (!existing) return res.status(404).json({ error: 'Series not found.' });
      const nextSeries = {
        ...existing,
        logoKey: null,
        logoWidth: null,
        logoHeight: null,
        logoTreatment: null,
      };
      const entry = await saveSeriesLogged(store, existing, nextSeries, now());
      const updated = (await store.getSeries(slug)) ?? nextSeries;
      res.json({ series: updated, historyId: entry?.id ?? null });
    } catch (err) {
      logServerError('logoAdminRouter.seriesDelete', err);
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
