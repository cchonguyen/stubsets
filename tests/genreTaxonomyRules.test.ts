import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The genre taxonomy rules (docs/specs/genre-taxonomy-phase-a.md, section 9) guard privacy and
// the owner's curated links. These checks keep their key clauses from being dropped.
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('AGENTS.md points at 07-artist-genres and keeps strict privacy separation', () => {
  const agents = read('AGENTS.md');
  assert.ok(agents.includes('docs/architecture/07-artist-genres.md'), 'AGENTS.md must point to 07-artist-genres.md');
  assert.ok(agents.includes('Strict privacy separation'), 'AGENTS.md must keep strict privacy separation');
});

test('07-artist-genres.md keeps the genre taxonomy guards', () => {
  const doc = read('docs/architecture/07-artist-genres.md');
  for (const clause of [
    'never read the stored `parent`',
    'never adds to a total',
    'from shared tables (`artist_genres`, `performances`), and never over a `curated` link',
    "No link is computed from any member's events, attendance or companions.",
    'Music-story and MusicBrainz weights stay as they were sent.',
  ]) {
    assert.ok(doc.includes(clause), `07-artist-genres.md is missing: ${clause}`);
  }
});

test('REQUIREMENTS.md keeps shared tables away from personal fields', () => {
  assert.ok(read('REQUIREMENTS.md').includes('shared catalog tables never hold personal fields'));
});

test('ARCHITECTURE.md points at the taxonomy spec', () => {
  assert.ok(read('ARCHITECTURE.md').includes('docs/specs/genre-taxonomy-phase-a.md'));
});
