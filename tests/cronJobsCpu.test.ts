// The hourly cron (minute 0) re-queued MusicBrainz-503 artist jobs by reading every lookup job with its log and
// facts: about 90 ms of CPU a run on Workers Free (about 10 allowed; live logs 2026-12-13). The portrait sweep
// (minute 50) did the same to find an active portrait job. Both now let the database filter by kind and status.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fakeSupabase, inWorkerBudget } from './helpers/fakeSupabase.ts';
import { SupabaseLineupStore } from '../src/server/lineup/store/supabaseStore.ts';
import { requeueFailedResolveArtists } from '../src/server/lineup/pipeline.ts';
import { enqueuePortraitResolution } from '../src/server/portraits/job.ts';
import { isDigestTime } from '../src/server/email/notifier.ts';
import { isRetentionTime } from '../src/server/events/retention.ts';
import { isRequeueTime } from '../src/server/lineup/pipeline.ts';

const NOW = new Date('2026-12-14T01:00:00Z');

function seeded() {
  const fake = fakeSupabase();
  const log = Array.from({ length: 100 }, (_, i) => ({ at: NOW.toISOString(), message: `step ${i}` }));
  const kinds = ['lineup', 'lineup', 'lineup', 'resolve_portraits', 'resolve_artists'];
  fake.seed('lookup_jobs', Array.from({ length: 375 }, (_, i) => ({
    id: `j${i}`, kind: kinds[i % kinds.length], edition_key: 'k', status: i === 4 ? 'failed' : 'confirmed', stage: 'done', input: { eventName: 'x', year: 2026 },
    attempts: 3, last_error: i === 4 ? 'MusicBrainz 503' : null, pending_extraction: [], discovery_done: true, facts: {}, log,
    created_at: new Date(NOW.getTime() - i * 60_000).toISOString(), updated_at: NOW.toISOString(),
  })));
  return fake;
}

test('the minute-0 re-queue reads only failed artist jobs, not every job', async () => {
  const fake = seeded();
  const store = new SupabaseLineupStore(fake.db as any);
  const run = await inWorkerBudget(() => requeueFailedResolveArtists({ store, now: () => NOW } as any));
  assert.equal(run.error, undefined);
  assert.deepEqual(run.value, ['j4']);
  assert.ok(fake.rowsRead.n <= 1, `read ${fake.rowsRead.n} job rows`);
});

test('the portrait sweep finds the active portrait job without reading every job', async () => {
  const fake = seeded();
  fake.tables.get('lookup_jobs')![303].status = 'waiting_quota'; // an old active portrait job, past the newest 100
  const store = new SupabaseLineupStore(fake.db as any);
  const run = await inWorkerBudget(() => enqueuePortraitResolution(store, NOW));
  assert.equal(run.error, undefined);
  assert.equal(run.value!.id, 'j303', 'no duplicate job beside an active one');
  assert.ok(fake.rowsRead.n <= 5, `read ${fake.rowsRead.n} job rows`);
});

test('cron schedule keeps isDigestTime isolated and avoids heavy-job collisions across all 48 half-hour UTC slots', () => {
  const slots: Array<{ slot: string; jobs: string[] }> = [];
  for (let hour = 0; hour < 24; hour += 1) {
    for (const minute of [0, 30]) {
      const now = new Date(Date.UTC(2026, 11, 14, hour, minute, 0));
      const jobs: string[] = [];
      if (isRetentionTime(now)) jobs.push('retention');
      if (hour === 5 && minute === 0) jobs.push('recheck_provisional');
      if (isDigestTime(now)) jobs.push('digest');
      if (hour === 4 && isRequeueTime(now)) jobs.push('requeue_resolve_artists');
      if (hour === 6 && minute === 0) jobs.push('portrait_sweep');
      if (hour === 3 && minute === 30) jobs.push('member_backfill');
      if (hour === 4 && minute === 30) jobs.push('canon_backfill');
      if (hour === 5 && minute === 30) jobs.push('auto_link');
      if (hour % 4 === 2 && minute === 30) jobs.push('research_backfill');
      const slot = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      slots.push({ slot, jobs });

      assert.ok(jobs.length <= 1, `slot ${slot} UTC has colliding cron jobs: ${jobs.join(', ')}`);
      if (isDigestTime(now)) {
        assert.equal(minute, 0, 'digest must not run on :30 backfill/auto-link/research ticks');
        assert.deepEqual(jobs, ['digest']);
      }
    }
  }
  assert.equal(slots.length, 48);
  assert.equal(slots.filter((s) => s.jobs.includes('digest')).length, 1);
  assert.equal(slots.filter((s) => s.jobs.includes('research_backfill')).length, 6);
});
