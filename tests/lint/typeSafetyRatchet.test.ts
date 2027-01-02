import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SERVER_AS_ANY_CEILING = 128;

async function walk(dir: string, exts: RegExp): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full, exts)));
    else if (exts.test(entry.name)) out.push(full);
  }
  return out;
}

test('no ownerOnly as any middleware casts remain in src/', async () => {
  const files = await walk(path.join(ROOT, 'src'), /\.(ts|tsx)$/);
  const hits: string[] = [];
  for (const f of files) {
    const txt = await readFile(f, 'utf8');
    if (/\bownerOnly\s+as\s+any\b/.test(txt)) {
      hits.push(path.relative(ROOT, f).replace(/\\/g, '/'));
    }
  }
  assert.deepEqual(hits, [], `Found ownerOnly as any in: ${hits.join(', ')}`);
});

test('src/server/ as-any cast count stays at or below ratchet ceiling', async () => {
  const files = await walk(path.join(ROOT, 'src', 'server'), /\.ts$/);
  let total = 0;
  for (const f of files) {
    const txt = await readFile(f, 'utf8');
    const matches = txt.match(/\bas any\b/g);
    if (matches) total += matches.length;
  }
  assert.ok(
    total <= SERVER_AS_ANY_CEILING,
    `src/server/ has ${total} "as any" casts (ceiling ${SERVER_AS_ANY_CEILING}); type new code instead of adding escapes`,
  );
});
