import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { LoggedEvent } from '../src/server/events/types.ts';
import { yearStory } from '../src/services/yearStory.ts';

const root = path.resolve(import.meta.dirname, '..');

function makeEvent(id: string, date: string, acts: string[]): LoggedEvent {
  return {
    id,
    input: id,
    name: id,
    startDate: date,
    sources: {},
    details: { status: 'resolved', candidates: [], notes: [] },
    seen: acts.map((name) => ({ key: name.toLowerCase(), name, from: 'you' as const })),
    daysAttended: [],
    companions: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

test('yearStory appends poster finale card when includePoster is set and omits on 0 attended events', () => {
  const events = [
    makeEvent('s1', '2026-03-10', ['Porter Robinson', 'Madeon']),
    makeEvent('s2', '2026-06-15', ['Porter Robinson']),
  ];
  const withPoster = yearStory(events, 2026, undefined, { includePoster: true });
  const finale = withPoster[withPoster.length - 1];
  assert.equal(finale.kind, 'poster');
  if (finale.kind === 'poster') {
    assert.equal(finale.year, 2026);
    assert.equal(finale.shows, 2);
    assert.equal(finale.acts, 2);
    assert.deepEqual(finale.topActs, ['Porter Robinson', 'Madeon']);
  }

  // Empty year returns [] even when includePoster is true.
  assert.deepEqual(yearStory(events, 2025, undefined, { includePoster: true }), []);
  assert.deepEqual(yearStory([], 2026, undefined, { includePoster: true }), []);
});

test('ShareCards hard-locks shareSafe and forwards sample gate to GigPosterStudio', () => {
  const shareCardsSrc = readFileSync(path.join(root, 'src/components/ShareCards.tsx'), 'utf8');
  const match = shareCardsSrc.match(/<GigPosterStudio[\s\S]*?\/>/);
  assert.ok(match, 'ShareCards must render GigPosterStudio');
  assert.ok(match[0].includes('lockShareSafe'), 'ShareCards must hard-lock shareSafe on GigPosterStudio');
  assert.ok(match[0].includes('sample={sample}'), 'ShareCards must forward sample gate to GigPosterStudio');

  const studioSrc = readFileSync(path.join(root, 'src/components/gigPoster/GigPosterStudio.tsx'), 'utf8');
  assert.ok(
    studioSrc.includes('const effectiveShareSafe = lockShareSafe ? true : shareSafe;'),
    'GigPosterStudio must force shareSafe true when lockShareSafe is set',
  );
  assert.ok(
    studioSrc.includes('if (sample) {\n      sample();\n      return;\n    }'),
    'GigPosterStudio must gate PNG export behind sample() in /demo',
  );
});

test('YearStory wires onOpenPoster callback on the poster finale CTA', () => {
  const storySrc = readFileSync(path.join(root, 'src/components/YearStory.tsx'), 'utf8');
  assert.ok(storySrc.includes("case 'poster':"), 'YearStory must handle poster finale card');
  assert.ok(storySrc.includes('onClick={onOpenPoster}'), 'YearStory poster CTA must invoke onOpenPoster');

  const statsSrc = readFileSync(path.join(root, 'src/components/StatsView.tsx'), 'utf8');
  assert.ok(statsSrc.includes('scrollBehavior()'), 'StatsView must scroll to Gig Poster Studio via scrollBehavior()');
  assert.ok(statsSrc.includes('onOpenPoster={openPosterFromStory}'), 'StatsView must wire onOpenPoster into YearStory');
});
