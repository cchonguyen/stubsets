import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createMemoryBrandStore,
  createSupabaseBrandStore,
  setBrandLogo,
  undoBrandChange,
} from '../src/server/brands/store.ts';
import { resolveEvent } from '../src/server/events/inherit.ts';
import type { LoggedEvent } from '../src/server/events/types.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { fakeSupabase } from './helpers/fakeSupabase.ts';

test('setBrandLogo + undoBrandChange round-trips logo metadata cleanly in brand_history', async () => {
  const store = createMemoryBrandStore([{ id: 'b1', name: 'EDC', aliases: [], organizationIds: [] }]);
  const deps = { store, newId: () => 'h1', at: () => '2026-12-29T00:00:00Z' };

  const entry = await setBrandLogo(deps, 'b1', {
    logoKey: 'logos/0123456789abcdef-512.webp',
    logoWidth: 512,
    logoHeight: 160,
    logoTreatment: 'mono_light',
  });
  const after = await store.getBrand('b1');
  assert.equal(after?.logoKey, 'logos/0123456789abcdef-512.webp');
  assert.equal(after?.logoWidth, 512);
  assert.equal(after?.logoHeight, 160);
  assert.equal(after?.logoTreatment, 'mono_light');

  await undoBrandChange(deps, entry.id);
  const restored = await store.getBrand('b1');
  assert.equal(restored?.logoKey, null);
  assert.equal(restored?.logoTreatment, null);
});

test('SupabaseLineupStore resolves effectiveLogo = series.logo ?? brand.logo and resolves onto LoggedEvent', async () => {
  const fake = fakeSupabase();
  fake.seed('event_editions', [
    {
      id: 'ed-brand',
      key: 'edc-lv/2025',
      series_slug: 'edc-lv',
      year: 2025,
      name: 'EDC Las Vegas 2025',
      status: 'verified',
      updated_at: '2026-12-29T00:00:00Z',
      event_series: {
        name: 'EDC Las Vegas',
        brand: 'EDC',
        brand_id: 'b-edc',
        kind: 'festival',
        logo_key: null,
        logo_width: null,
        logo_height: null,
        logo_treatment: null,
        brands: {
          name: 'EDC',
          artist_keys: [],
          logo_key: 'logos/aaaaaaaaaaaaaaaa-512.webp',
          logo_width: 512,
          logo_height: 180,
          logo_treatment: 'full_color',
        },
      },
    },
    {
      id: 'ed-override',
      key: 'edc-orlando/2025',
      series_slug: 'edc-orlando',
      year: 2025,
      name: 'EDC Orlando 2025',
      status: 'verified',
      updated_at: '2026-12-29T00:00:00Z',
      event_series: {
        name: 'EDC Orlando',
        brand: 'EDC',
        brand_id: 'b-edc',
        kind: 'festival',
        logo_key: 'logos/bbbbbbbbbbbbbbbb-512.webp',
        logo_width: 400,
        logo_height: 200,
        logo_treatment: 'mono_dark',
        brands: {
          name: 'EDC',
          artist_keys: [],
          logo_key: 'logos/aaaaaaaaaaaaaaaa-512.webp',
          logo_width: 512,
          logo_height: 180,
          logo_treatment: 'full_color',
        },
      },
    },
  ]);

  const store = new SupabaseLineupStore(fake.db);
  const [brandHdr, overrideHdr] = await store.getEditionHeaders(['ed-brand', 'ed-override']);
  assert.equal(brandHdr.logoKey, 'logos/aaaaaaaaaaaaaaaa-512.webp');
  assert.equal(brandHdr.logoWidth, 512);
  assert.equal(brandHdr.logoHeight, 180);
  assert.equal(brandHdr.logoTreatment, 'full_color');

  assert.equal(overrideHdr.logoKey, 'logos/bbbbbbbbbbbbbbbb-512.webp');
  assert.equal(overrideHdr.logoWidth, 400);
  assert.equal(overrideHdr.logoHeight, 200);
  assert.equal(overrideHdr.logoTreatment, 'mono_dark');

  const ev = resolveEvent(
    {
      id: 'ev1',
      input: 'EDC Orlando',
      name: 'EDC Orlando',
      editionId: 'ed-override',
      seen: [],
      companions: [],
      daysAttended: [],
      sources: {},
      details: { status: 'pending', candidates: [], notes: [] },
      createdAt: '2026-12-29T00:00:00Z',
      updatedAt: '2026-12-29T00:00:00Z',
    } as LoggedEvent,
    overrideHdr,
  );
  assert.equal(ev.logoKey, 'logos/bbbbbbbbbbbbbbbb-512.webp');
  assert.equal(ev.logoTreatment, 'mono_dark');
});

test('pre-migration missing logo columns fall back cleanly in BrandStore and SupabaseLineupStore', async () => {
  const fake = fakeSupabase();
  fake.seed('brands', [{ id: 'b1', name: 'EDC', aliases: [], organization_ids: [], artist_keys: [] }]);
  fake.seed('event_series', [{ slug: 'edc-lv', name: 'EDC Las Vegas', kind: 'festival', artist_keys: [] }]);
  fake.seed('event_editions', [
    { id: 'ed1', key: 'edc-lv/2025', series_slug: 'edc-lv', year: 2025, name: 'EDC Las Vegas 2025', status: 'verified', updated_at: '2026-12-29T00:00:00Z' },
  ]);

  const missingLogoErr = { code: '42703', message: 'column brands.logo_key does not exist' };
  const failingBuilder = () => {
    const fail = () => Promise.resolve({ data: null, error: missingLogoErr, count: null });
    const b: any = {
      eq: () => b,
      in: () => b,
      contains: () => b,
      order: () => b,
      range: () => b,
      limit: () => b,
      maybeSingle: fail,
      single: fail,
      then: (res: any, rej: any) => fail().then(res, rej),
    };
    return b;
  };
  const wrappedDb = {
    from(table: string) {
      const inner = fake.db.from(table);
      return new Proxy(inner, {
        get(target, prop: string) {
          if (prop === 'select') {
            return (cols?: string, opts?: any) => {
              if (/logo_key/.test(cols ?? '')) return failingBuilder();
              return target.select(cols, opts);
            };
          }
          if (prop === 'upsert') {
            return (row: any, opts?: any) => {
              if (row && typeof row === 'object' && 'logo_key' in row) {
                return Promise.resolve({ data: null, error: missingLogoErr });
              }
              return target.upsert(row, opts);
            };
          }
          return target[prop];
        },
      });
    },
    rpc: fake.db.rpc.bind(fake.db),
  };

  const brandStore = createSupabaseBrandStore(wrappedDb as any);
  const brands = await brandStore.listBrands();
  assert.equal(brands.length, 1);
  assert.equal(brands[0].logoKey, null);
  await brandStore.saveBrand({ ...brands[0], logoKey: 'logos/0123456789abcdef-512.webp', logoTreatment: 'full_color' });

  const lineupStore = new SupabaseLineupStore(wrappedDb as any);
  const hdr = await lineupStore.getEditionHeader('ed1');
  assert.equal(hdr?.id, 'ed1');
  assert.equal(hdr?.logoKey, undefined);
});

test('FileLineupStore resolves series logo override and brand fallback onto EditionHeader', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stubsets-logos-'));
  try {
    const store = new FileLineupStore(path.join(dir, 'store.json'));
    await store.upsertSeries({
      slug: 'edc-lv',
      name: 'EDC Las Vegas',
      kind: 'festival',
      brandLogoKey: 'logos/aaaaaaaaaaaaaaaa-512.webp',
      brandLogoWidth: 512,
      brandLogoHeight: 160,
      brandLogoTreatment: 'full_color',
    });
    await store.upsertEdition({
      id: 'ed1',
      key: 'edc-lv/2025',
      seriesSlug: 'edc-lv',
      year: 2025,
      name: 'EDC Las Vegas 2025',
      status: 'verified',
      performances: [],
      updatedAt: '2026-12-29T00:00:00Z',
    });
    const [h1] = await store.getEditionHeaders(['ed1']);
    assert.equal(h1.logoKey, 'logos/aaaaaaaaaaaaaaaa-512.webp');
    assert.equal(h1.logoTreatment, 'full_color');

    await store.upsertSeries({
      slug: 'edc-lv',
      name: 'EDC Las Vegas',
      kind: 'festival',
      logoKey: 'logos/bbbbbbbbbbbbbbbb-512.webp',
      logoWidth: 400,
      logoHeight: 200,
      logoTreatment: 'mono_light',
      brandLogoKey: 'logos/aaaaaaaaaaaaaaaa-512.webp',
      brandLogoWidth: 512,
      brandLogoHeight: 160,
      brandLogoTreatment: 'full_color',
    });
    const [h2] = await store.getEditionHeaders(['ed1']);
    assert.equal(h2.logoKey, 'logos/bbbbbbbbbbbbbbbb-512.webp');
    assert.equal(h2.logoTreatment, 'mono_light');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('migration 0103_festival_logos.sql adds logo columns, constraints, bundle projections, and preserves RPC grants', () => {
  const sql = readFileSync(new URL('../supabase/migrations/0103_festival_logos.sql', import.meta.url), 'utf8');
  assert.match(sql, /alter table public\.brands add column if not exists logo_key text;/i);
  assert.match(sql, /alter table public\.event_series add column if not exists logo_key text;/i);
  assert.match(sql, /'logo_key', s\.logo_key/);
  assert.match(sql, /'logo_key', b\.logo_key/);
  assert.match(sql, /revoke all on function public\.get_member_events_bundle\(uuid\) from public, anon;/i);
  assert.match(sql, /grant execute on function public\.get_member_events_bundle\(uuid\) to authenticated, service_role;/i);
});

test('migration 0104_brand_history_operations.sql allows all BrandOperation values including artists and logo', () => {
  const sql = readFileSync(new URL('../supabase/migrations/0104_brand_history_operations.sql', import.meta.url), 'utf8');
  assert.match(sql, /drop constraint if exists brand_history_operation_check/i);
  assert.match(
    sql,
    /add constraint brand_history_operation_check[\s\S]*check\s*\(\s*operation in \('rename',\s*'merge',\s*'organization',\s*'artists',\s*'logo'\)\s*\)/i,
  );
});
