import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  computeRasterDimensions,
  hasEffectiveLogo,
  isSvgFile,
  logoUrlsForKey,
  MAX_LOGO_UPLOAD_BYTES,
  validateLogoFile,
} from '../src/services/logoUpload';
import { LogoUploadPanel } from '../src/components/LogoUploadPanel';
import { readDismissedHeadliners, writeDismissedHeadliners } from '../src/components/HeadlinerFillPanel';

test('logoUrlsForKey derives both 512 and 1024 public URLs and rejects traversal', () => {
  assert.deepEqual(logoUrlsForKey('logos/abcdef0123456789-512.webp'), {
    url512: '/logos/abcdef0123456789-512.webp',
    url1024: '/logos/abcdef0123456789-1024.webp',
  });
  assert.deepEqual(logoUrlsForKey('abcdef0123456789-1024.png'), {
    url512: '/logos/abcdef0123456789-512.png',
    url1024: '/logos/abcdef0123456789-1024.png',
  });
  assert.equal(logoUrlsForKey(null), null);
  assert.equal(logoUrlsForKey(''), null);
  assert.equal(logoUrlsForKey('../etc/passwd'), null);
  assert.equal(logoUrlsForKey('logos/sub/nested.webp'), null);
});

test('validateLogoFile and computeRasterDimensions enforce SVG and raster guardrails', () => {
  assert.equal(isSvgFile({ type: 'image/svg+xml', name: 'mark.svg' }), true);
  assert.equal(isSvgFile({ type: '', name: 'wordmark.SVG' }), true);
  assert.equal(isSvgFile({ type: 'image/png', name: 'wordmark.png' }), false);

  assert.equal(validateLogoFile({ type: 'image/png', name: 'a.png', size: 1024 }), null);
  assert.equal(validateLogoFile({ type: 'image/webp', name: 'a.webp', size: 1024 }), null);
  assert.equal(validateLogoFile({ type: 'image/svg+xml', name: 'a.svg', size: 1024 }), null);
  assert.match(validateLogoFile({ type: 'application/pdf', name: 'a.pdf', size: 1024 }) ?? '', /PNG, WebP, JPEG, or SVG/);
  assert.match(validateLogoFile({ type: 'image/png', name: 'big.png', size: MAX_LOGO_UPLOAD_BYTES + 1 }) ?? '', /5 MB/);
  assert.match(validateLogoFile({ type: 'image/png', name: 'empty.png', size: 0 }) ?? '', /empty/);

  assert.deepEqual(computeRasterDimensions(4000, 1000), { width: 1024, height: 256 });
  assert.deepEqual(computeRasterDimensions(800, 800), { width: 512, height: 512 });
  assert.deepEqual(computeRasterDimensions(0, 0), { width: 1024, height: 512 });
});

test('hasEffectiveLogo handles direct and brand-inherited logos for Missing logo filter', () => {
  assert.equal(hasEffectiveLogo({ logoKey: null, brandLogoKey: null }), false);
  assert.equal(hasEffectiveLogo({ logoKey: 'logos/a-512.webp', brandLogoKey: null }), true);
  assert.equal(hasEffectiveLogo({ logoKey: null, brandLogoKey: 'logos/b-512.webp' }), true);
});

test('LogoUploadPanel renders Brand unset, Series inherited, and Series override states with 3 live swatches', () => {
  const noop = async () => {};

  const brandEmpty = renderToStaticMarkup(
    React.createElement(LogoUploadPanel, {
      scope: 'brand',
      name: 'Insomniac',
      ownLogo: { key: null },
      onUpload: noop,
      onRemove: noop,
    }),
  );
  assert.match(brandEmpty, /Missing logo/);
  assert.match(brandEmpty, /Upload logo/);
  assert.doesNotMatch(brandEmpty, /data-logo-swatch/);

  const seriesInherited = renderToStaticMarkup(
    React.createElement(LogoUploadPanel, {
      scope: 'series',
      name: 'EDC Las Vegas',
      ownLogo: { key: null },
      inheritedLogo: {
        key: 'logos/1111111111111111-512.webp',
        width: 400,
        height: 120,
        treatment: 'mono_dark',
        sourceName: 'Insomniac',
      },
      onUpload: noop,
      onRemove: noop,
    }),
  );
  assert.match(seriesInherited, /Inherited from Insomniac/);
  assert.match(seriesInherited, /Override logo/);
  assert.match(seriesInherited, /data-logo-swatch="dark"/);
  assert.match(seriesInherited, /data-logo-swatch="light"/);
  assert.match(seriesInherited, /data-logo-swatch="thermal"/);
  assert.match(seriesInherited, /mask-image:url/);
  assert.match(seriesInherited, /data-logo-treatment="mono_dark"/);

  const seriesOverride = renderToStaticMarkup(
    React.createElement(LogoUploadPanel, {
      scope: 'series',
      name: 'EDC Las Vegas',
      ownLogo: {
        key: 'logos/2222222222222222-512.webp',
        width: 500,
        height: 160,
        treatment: 'full_color',
      },
      inheritedLogo: {
        key: 'logos/1111111111111111-512.webp',
        sourceName: 'Insomniac',
      },
      onUpload: noop,
      onRemove: noop,
    }),
  );
  assert.match(seriesOverride, /Series override/);
  assert.match(seriesOverride, /Clear override/);
  assert.match(seriesOverride, /data-logo-treatment="full_color"/);
  assert.match(seriesOverride, /<img[^>]+src="\/logos\/2222222222222222-512\.webp"/);
});

test('HeadlinerFillPanel dismissed helpers persist and restore edition IDs cleanly', () => {
  const mem = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };
  assert.equal(readDismissedHeadliners(fakeStorage).size, 0);
  writeDismissedHeadliners(new Set(['ed-1', 'ed-2']), fakeStorage);
  assert.deepEqual([...readDismissedHeadliners(fakeStorage)].sort(), ['ed-1', 'ed-2']);

  mem.set('stubsets.headlinerFill.dismissed', 'not-valid-json');
  assert.equal(readDismissedHeadliners(fakeStorage).size, 0);
});
