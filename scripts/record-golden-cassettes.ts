import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createRateLimitedFetcher } from '../src/server/lineup/http.ts';
import { clashfinderFinder, setlistfmFinder, ticketmasterFinder, type DetailFinder, type DetailQuery } from '../src/server/events/details.ts';
import { ALL_BUCKETS, findForbiddenPiiKeys, type GoldenBucket, type GoldenEvalCase } from '../tests/eval/goldenSchema.ts';

dotenv.config();

export const EVAL_BRAVE_MONTHLY_CAP = 250;
export const DEFAULT_MAX_BRAVE = 25;
export const BUDGET_LEDGER_PATH = path.resolve(process.cwd(), '.tmp/eval-brave-budget.json');
const FIXTURES_PATH = path.resolve(process.cwd(), 'tests/eval/fixtures/goldenEvents.json');

export type BraveBudgetLedger = Record<string, { used: number; updatedAt: string }>;

export interface RecorderArgs {
  cases?: string[];
  bucket?: GoldenBucket;
  maxBrave: number;
  dryRun: boolean;
  allowPaidLlm: boolean;
  structuredOnly: boolean;
}

export function currentMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function parseRecorderArgs(argv: string[]): RecorderArgs {
  const dryRun = argv.includes('--dry-run');
  const allowPaidLlm = argv.includes('--allow-paid-llm');
  const structuredOnly = argv.includes('--structured-only');
  const casesArg = argv.find((a) => a.startsWith('--cases='));
  const bucketArg = argv.find((a) => a.startsWith('--bucket='));
  const maxArg = argv.find((a) => a.startsWith('--max-brave='));

  const maxBrave = maxArg ? Math.max(0, Number(maxArg.split('=')[1])) : DEFAULT_MAX_BRAVE;
  if (!Number.isFinite(maxBrave)) throw new Error(`Invalid --max-brave value: ${maxArg}`);

  return {
    cases: casesArg ? casesArg.slice('--cases='.length).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    bucket: bucketArg ? (bucketArg.slice('--bucket='.length).trim() as GoldenBucket) : undefined,
    maxBrave,
    dryRun,
    allowPaidLlm,
    structuredOnly,
  };
}

export function checkBraveBudget(
  ledger: BraveBudgetLedger,
  month: string,
  planned: number,
  cap = EVAL_BRAVE_MONTHLY_CAP,
): { ok: true; used: number; remaining: number } | { ok: false; used: number; remaining: number; reason: string } {
  const used = ledger[month]?.used ?? 0;
  const remaining = Math.max(0, cap - used);
  if (used + planned > cap) {
    return {
      ok: false,
      used,
      remaining,
      reason: `Automated Brave eval budget exceeded for ${month}: used ${used} + planned ${planned} > cap ${cap} (remaining: ${remaining}).`,
    };
  }
  return { ok: true, used, remaining: Math.max(0, cap - used - planned) };
}

async function readLedger(ledgerPath = BUDGET_LEDGER_PATH): Promise<BraveBudgetLedger> {
  try {
    const raw = await readFile(ledgerPath, 'utf8');
    return JSON.parse(raw) as BraveBudgetLedger;
  } catch {
    return {};
  }
}

async function writeLedger(ledger: BraveBudgetLedger, ledgerPath = BUDGET_LEDGER_PATH): Promise<void> {
  await mkdir(path.dirname(ledgerPath), { recursive: true });
  await writeFile(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
}

function selectCases(all: GoldenEvalCase[], args: RecorderArgs): GoldenEvalCase[] {
  if (args.structuredOnly) {
    let selected = all;
    if (args.cases?.length) {
      const want = new Set(args.cases);
      selected = selected.filter((c) => want.has(c.id));
    }
    if (args.bucket) {
      selected = selected.filter((c) => c.bucket === args.bucket);
    }
    return selected;
  }
  if (args.cases?.length || args.bucket) {
    let selected = all;
    if (args.cases?.length) {
      const want = new Set(args.cases);
      selected = selected.filter((c) => want.has(c.id));
    }
    if (args.bucket) {
      selected = selected.filter((c) => c.bucket === args.bucket);
    }
    return selected.slice(0, args.maxBrave);
  }
  // Round-robin stratify across all buckets when no explicit filter is passed.
  const queues = ALL_BUCKETS.map((b) => all.filter((c) => c.bucket === b));
  const out: GoldenEvalCase[] = [];
  let idx = 0;
  while (out.length < args.maxBrave) {
    let added = false;
    for (const q of queues) {
      if (idx < q.length && out.length < args.maxBrave) {
        out.push(q[idx]);
        added = true;
      }
    }
    if (!added) break;
    idx += 1;
  }
  return out;
}

function scrubSourceUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const key of ['apikey', 'api_key', 'authPublicKey', 'authUsername', 'token', 'key']) {
      u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export type StructuredCassetteEntry = NonNullable<GoldenEvalCase['mockUpstream']>['structured'];

// Merge structured cassettes per sourceType: replace a provider's entries ONLY when
// the current run returned non-empty hits for that provider; preserve existing entries otherwise.
export function mergeStructuredByProvider(
  existing: StructuredCassetteEntry,
  incoming: StructuredCassetteEntry,
): NonNullable<StructuredCassetteEntry> {
  const byProvider = new Map<string, NonNullable<StructuredCassetteEntry>>();
  for (const row of existing ?? []) {
    const list = byProvider.get(row.sourceType) ?? [];
    list.push(row);
    byProvider.set(row.sourceType, list);
  }
  const incomingByProvider = new Map<string, NonNullable<StructuredCassetteEntry>>();
  for (const row of incoming ?? []) {
    const list = incomingByProvider.get(row.sourceType) ?? [];
    list.push(row);
    incomingByProvider.set(row.sourceType, list);
  }
  for (const [provider, rows] of incomingByProvider.entries()) {
    if (rows.length > 0) byProvider.set(provider, rows);
  }
  return [...byProvider.values()].flat();
}

async function main() {
  const args = parseRecorderArgs(process.argv.slice(2));
  const month = currentMonthKey();
  const ledger = await readLedger();
  const allCases = JSON.parse(await readFile(FIXTURES_PATH, 'utf8')) as GoldenEvalCase[];
  const selected = selectCases(allCases, args);
  const plannedBrave = args.structuredOnly ? 0 : selected.length;

  const budget = checkBraveBudget(ledger, month, plannedBrave, EVAL_BRAVE_MONTHLY_CAP);
  if (!budget.ok) {
    throw new Error(budget.reason);
  }

  const structuredFinders: DetailFinder[] = [ticketmasterFinder, setlistfmFinder, clashfinderFinder];
  const enabledStructured = structuredFinders.filter((f) => f.enabled()).map((f) => f.id);

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          structuredOnly: args.structuredOnly,
          month,
          selectedCases: selected.length,
          selectedByBucket: Object.fromEntries(ALL_BUCKETS.map((b) => [b, selected.filter((c) => c.bucket === b).length])),
          enabledStructuredProviders: enabledStructured,
          maxBravePerRun: args.maxBrave,
          plannedBraveCalls: plannedBrave,
          monthlyUsed: budget.used,
          monthlyCap: EVAL_BRAVE_MONTHLY_CAP,
          monthlyRemainingAfterRun: budget.remaining,
          allowPaidLlm: args.allowPaidLlm,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.structuredOnly) {
    const fetcher = createRateLimitedFetcher();
    const now = new Date();
    const providerCounts: Record<'ticketmaster' | 'setlistfm' | 'clashfinder', number> = {
      ticketmaster: 0,
      setlistfm: 0,
      clashfinder: 0,
    };
    const errors: string[] = [];
    let casesWithHits = 0;

    for (const evalCase of selected) {
      const q: DetailQuery = {
        name: evalCase.rawBlurb,
        year: evalCase.inputHints?.year,
        city: evalCase.inputHints?.city,
      };
      const structured: NonNullable<GoldenEvalCase['mockUpstream']>['structured'] = [];
      for (const finder of structuredFinders) {
        if (!finder.enabled()) continue;
        if (!q.year && !finder.withoutYear) continue;
        try {
          const found = await finder.find(q, fetcher, now);
          for (const c of found.slice(0, 5)) {
            const src = c.sources[0];
            if (!src) continue;
            const sourceType = src.sourceType as 'ticketmaster' | 'setlistfm' | 'clashfinder';
            if (sourceType !== 'ticketmaster' && sourceType !== 'setlistfm' && sourceType !== 'clashfinder') continue;
            structured.push({
              sourceType,
              sourceUrl: scrubSourceUrl(src.sourceUrl),
              ...(c.name ? { name: c.name } : {}),
              ...(c.tourName ? { tourName: c.tourName } : {}),
              ...(c.startDate ? { startDate: c.startDate } : {}),
              ...(c.endDate ? { endDate: c.endDate } : {}),
              ...(c.venue ? { venue: c.venue } : {}),
              ...(c.city ? { city: c.city } : {}),
              ...(c.region ? { region: c.region } : {}),
              ...(c.country ? { country: c.country } : {}),
              ...(c.performers?.length ? { performers: c.performers.map((p) => p.name).slice(0, 15) } : {}),
              ...(c.eventTypeHints?.length ? { eventTypeHints: c.eventTypeHints } : {}),
              ...(typeof c.billSize === 'number' && c.billSize > 0 ? { billSize: c.billSize } : {}),
              ...(c.chooseOnly ? { chooseOnly: true } : {}),
            });
            providerCounts[sourceType] += 1;
          }
        } catch (err) {
          errors.push(`${evalCase.id}/${finder.id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const mergedStructured = mergeStructuredByProvider(evalCase.mockUpstream?.structured, structured);
      if (mergedStructured.length > 0) casesWithHits += 1;
      evalCase.mockUpstream = { ...(evalCase.mockUpstream ?? {}), structured: mergedStructured };
    }

    const piiHits = findForbiddenPiiKeys(allCases, 'goldenEvents');
    if (piiHits.length > 0) {
      throw new Error(`Aborted structured recording — forbidden PII keys detected: ${piiHits.join(', ')}`);
    }

    await writeFile(FIXTURES_PATH, `${JSON.stringify(allCases, null, 2)}\n`, 'utf8');
    console.log(
      JSON.stringify(
        {
          structuredRecorded: true,
          plannedBraveCalls: 0,
          selectedCases: selected.length,
          enabledStructuredProviders: enabledStructured,
          casesWithHits,
          providerCounts,
          errorCount: errors.length,
          ...(errors.length ? { errors: errors.slice(0, 10) } : {}),
          monthlyUsed: budget.used,
          monthlyRemaining: EVAL_BRAVE_MONTHLY_CAP - budget.used,
        },
        null,
        2,
      ),
    );
    return;
  }

  const braveKey = process.env.BRAVE_SEARCH_API_KEY;
  if (!braveKey) {
    throw new Error('BRAVE_SEARCH_API_KEY is required for live cassette recording.');
  }

  let callsMade = 0;
  for (const evalCase of selected) {
    const query = [evalCase.rawBlurb, evalCase.inputHints?.year, evalCase.inputHints?.city].filter(Boolean).join(' ');
    const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': braveKey },
    });
    callsMade += 1;
    if (!res.ok) {
      throw new Error(`Brave Search returned HTTP ${res.status} on ${evalCase.id}`);
    }
    const json = (await res.json()) as { web?: { results?: Array<{ url?: string; title?: string; description?: string }> } };
    const brave = (json.web?.results ?? [])
      .filter((r) => typeof r.url === 'string')
      .slice(0, 5)
      .map((r) => ({
        url: String(r.url),
        title: String(r.title ?? '').slice(0, 140),
        description: String(r.description ?? '').slice(0, 260),
      }));
    evalCase.mockUpstream = { ...(evalCase.mockUpstream ?? {}), brave };
  }

  ledger[month] = { used: (ledger[month]?.used ?? 0) + callsMade, updatedAt: new Date().toISOString() };
  await writeLedger(ledger);
  await writeFile(FIXTURES_PATH, `${JSON.stringify(allCases, null, 2)}\n`, 'utf8');
  console.log(
    JSON.stringify(
      { recorded: true, month, callsMade, monthlyUsed: ledger[month].used, monthlyRemaining: EVAL_BRAVE_MONTHLY_CAP - ledger[month].used },
      null,
      2,
    ),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
