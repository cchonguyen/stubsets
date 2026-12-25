import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { ALL_BUCKETS, type GoldenBucket, type GoldenEvalCase } from '../tests/eval/goldenSchema.ts';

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
}

export function currentMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function parseRecorderArgs(argv: string[]): RecorderArgs {
  const dryRun = argv.includes('--dry-run');
  const allowPaidLlm = argv.includes('--allow-paid-llm');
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

async function main() {
  const args = parseRecorderArgs(process.argv.slice(2));
  const month = currentMonthKey();
  const ledger = await readLedger();
  const allCases = JSON.parse(await readFile(FIXTURES_PATH, 'utf8')) as GoldenEvalCase[];
  const selected = selectCases(allCases, args);
  const plannedBrave = selected.length;

  const budget = checkBraveBudget(ledger, month, plannedBrave, EVAL_BRAVE_MONTHLY_CAP);
  if (!budget.ok) {
    throw new Error(budget.reason);
  }

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          month,
          selectedCases: selected.length,
          selectedByBucket: Object.fromEntries(ALL_BUCKETS.map((b) => [b, selected.filter((c) => c.bucket === b).length])),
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
