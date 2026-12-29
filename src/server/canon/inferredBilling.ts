// Inferred billing roles for a shared edition (docs/specs/inferred-values.md, "Rules for an inferred value").
// A concert named after one of its acts infers that act as headliner and the others as support. It is never
// stored as a billing role: it sits in edition_inferences with field 'billing' and the act as its subject.
// Every change goes through recordEditionNote so it lands in edition_changes and can be undone.
import type { Edition, EditionInference, InferenceInput } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import type { Billing } from '../lineup/billing';
import { isBilling } from '../lineup/billing';
import { normalizeName } from '../lineup/normalizeName';
import { CONCERT_MAX_ACTS, lineupFacts } from '../events/scale';
import { INFERENCE_ADDED_KEY, recordEditionNote } from './editions';
import { resolveRecorded } from './inferences';

export const BILLING_INFER_RULE = 'billing-named-after-act';
export const BILLING_INFER_ACTOR = 'system:billing-infer';

// Tribute / theme-night titles should never promote a performer on the bill to headliner.
const NON_HEADLINER_TITLE_RE =
  /\b(?:tribute|emo\s+nite|emo\s+night|karaoke|sing[\s-]?along|cover\s+band|candlelight|themed?\s+night|dance\s+party|listening\s+party|music\s+of|night\s+of)\b/i;

// Minimum normalized length for non-exact whole-word matching inside a longer event title
// (prevents 1–2 char artist keys like "DJ", "LP", or "X" from false-matching words in titles).
const MIN_SUBSTRING_ACT_LEN = 3;

export interface BillingInference {
  subject: string; // the performance's artist key
  role: Billing;
  reason: string;
}

function matchEditionName(editionName: string, actName: string): 'exact' | 'whole-word' | null {
  const normTitle = normalizeName(editionName);
  const normAct = normalizeName(actName);
  if (!normTitle || !normAct) return null;
  if (normTitle === normAct) return 'exact';
  if (normAct.length < MIN_SUBSTRING_ACT_LEN) return null;
  const titleTokens = normTitle.split(' ');
  const actTokens = normAct.split(' ');
  if (actTokens.length > titleTokens.length) return null;
  for (let i = 0; i <= titleTokens.length - actTokens.length; i++) {
    let ok = true;
    for (let j = 0; j < actTokens.length; j++) {
      if (titleTokens[i + j] !== actTokens[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return 'whole-word';
  }
  return null;
}

function isFestivalOrBrandEdition(edition: Edition): boolean {
  if (edition.seriesKind === 'festival') return true;
  if (edition.format === 'festival' || edition.format === 'camping_festival') return true;
  if (edition.seriesBrandId || edition.seriesBrand) return true;
  if (edition.endDate && edition.endDate !== edition.startDate) return true;
  return false;
}

// The rule, in code only. Nothing here is a model call or a guess from a name alone.
export function billingInferencesFor(edition: Edition): BillingInference[] {
  if (isFestivalOrBrandEdition(edition)) return [];
  // Structural headliner links (edition, tour series, or curated brand) already resolve headliners
  // cleanly at read time with zero "Inferred" pill clutter: never emit inferred billing alongside them.
  if (edition.artistKeys?.length) return [];
  if (edition.seriesKind === 'tour' && edition.seriesArtistKeys?.length) return [];
  if (edition.seriesBrandArtistKeys?.length) return [];
  const facts = lineupFacts(edition);
  if (facts.acts > CONCERT_MAX_ACTS || facts.clashfinder) return [];
  const live = edition.performances.filter((p) => p.status !== 'cancelled');
  if (live.length === 0) return [];
  // An explicit headliner (or co-headliner) already exists on the bill: infer nothing.
  if (live.some((p) => p.billing === 'headliner')) return [];
  const rawTitle = edition.name ?? '';
  if (!normalizeName(rawTitle) || NON_HEADLINER_TITLE_RE.test(rawTitle)) return [];

  // 1-act standalone concert: exact normalized title match only.
  if (live.length === 1) {
    const solo = live[0];
    if (solo.billing) return [];
    if (matchEditionName(rawTitle, solo.name) !== 'exact') return [];
    return [{ subject: solo.artistKey, role: 'headliner', reason: `The event is named after ${solo.name}.` }];
  }

  // Support-only bill: all other live acts are marked support and exactly 1 live act is unmarked.
  // Infer that act as headliner ONLY when its name matches edition.name on a whole-word boundary.
  if (live.some((p) => p.billing === 'support')) {
    const unmarked = live.filter((p) => !p.billing);
    if (unmarked.length !== 1) return [];
    const candidate = unmarked[0];
    if (!matchEditionName(rawTitle, candidate.name)) return [];
    return [
      {
        subject: candidate.artistKey,
        role: 'headliner',
        reason: `The event is named after ${candidate.name} and the other ${live.length - 1} act(s) are billed as support.`,
      },
    ];
  }

  // Unbilled multi-act concert: exact normalized title match to one live act.
  const named = live.filter((p) => matchEditionName(rawTitle, p.name) === 'exact');
  if (named.length !== 1) return [];
  const head = named[0];
  const reason = `The event is named after ${head.name} and the lineup lists ${live.length - 1} other act(s).`;
  return live.map((p) => ({
    subject: p.artistKey,
    role: p.artistKey === head.artistKey ? 'headliner' : 'support',
    reason,
  }));
}

export interface InferredBilling {
  role: Billing;
  reason: string;
  inferenceId: string;
}

// The active billing inferences by act, for display on a linked event. Never written anywhere.
// When `edition` is provided, read-time billing inferences are computed in memory (skipping any
// subjects already present or explicitly rejected in `inferences`) with zero DB writes.
export function inferredBillingFor(inferences: EditionInference[], edition?: Edition | null): Record<string, InferredBilling> {
  const out: Record<string, InferredBilling> = {};
  const rejected = new Set<string>();
  for (const inf of inferences) {
    if (inf.field !== 'billing' || !inf.subject) continue;
    if (inf.status === 'rejected') {
      rejected.add(inf.subject);
      continue;
    }
    if (inf.status !== 'active' || !isBilling(inf.value)) continue;
    out[inf.subject] = { role: inf.value, reason: inf.reason, inferenceId: inf.id };
  }
  if (edition) {
    for (const d of billingInferencesFor(edition)) {
      if (out[d.subject] || rejected.has(d.subject)) continue;
      out[d.subject] = { role: d.role, reason: d.reason, inferenceId: `read:${edition.id}:${d.subject}` };
    }
  }
  return out;
}

export interface InferBillingResult {
  added: EditionInference[];
  resolved: EditionInference[];
}

// Heals the active billing inferences against the edition as it is now, then adds the rule's new ones.
// `edition` should be the reloaded edition. Running it twice adds nothing the second time.
export async function inferBillingRoles(
  store: LineupStore,
  edition: Edition,
  actor: string = BILLING_INFER_ACTOR,
): Promise<InferBillingResult> {
  const desired = billingInferencesFor(edition);
  const all = await store.listEditionInferences(edition.id);
  const resolved: EditionInference[] = [];

  for (const inf of all.filter((i) => i.field === 'billing' && i.status === 'active' && i.subject)) {
    const performance = edition.performances.find((p) => p.artistKey === inf.subject);
    let status: 'confirmed' | 'replaced';
    let reason: string;
    if (!performance || performance.status === 'cancelled') {
      status = 'replaced';
      reason = 'the act is no longer on the lineup';
    } else if (performance.billing) {
      status = performance.billing === inf.value ? 'confirmed' : 'replaced';
      reason = 'a stated billing arrived';
    } else if (desired.find((d) => d.subject === inf.subject)?.role !== inf.value) {
      status = 'replaced';
      reason = 'the lineup no longer fits the rule';
    } else {
      continue;
    }
    const row = await resolveRecorded(store, edition.id, inf.id, { status, by: actor, reason });
    if (row) resolved.push(row);
  }

  const activeSubjects = new Set(
    all.filter((i) => i.field === 'billing' && i.status === 'active').map((i) => i.subject),
  );
  // An owner's undo of an inferred role is not argued back in on the next lookup.
  const rejectedSubjects = new Set(
    all.filter((i) => i.field === 'billing' && i.status === 'rejected').map((i) => i.subject),
  );
  const added: EditionInference[] = [];
  for (const d of desired) {
    if (activeSubjects.has(d.subject) || rejectedSubjects.has(d.subject)) continue;
    const inputs: InferenceInput[] = [{ kind: 'record', table: 'event_editions', id: edition.id }];
    const row = await store.addEditionInference({
      editionId: edition.id,
      field: 'billing',
      subject: d.subject,
      value: d.role,
      reason: d.reason,
      rule: BILLING_INFER_RULE,
      inputs,
      parents: [],
      actor,
    });
    try {
      await recordEditionNote(store, {
        editionId: edition.id,
        actor,
        reason: `inferred billing for ${edition.name}: ${d.reason}`,
        after: { [INFERENCE_ADDED_KEY]: row.id, field: 'billing', subject: d.subject, value: d.role },
      });
    } catch (err) {
      // The inference has no history row, so it is withdrawn rather than left unrecorded.
      await store.resolveEditionInference(row.id, { status: 'rejected', by: actor, reason: 'its change record failed' });
      throw err;
    }
    added.push(row);
  }
  return { added, resolved };
}
