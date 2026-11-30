// Pure scoring for the router spike: tier mapping, the static baseline and the agreement numbers.
import baseline from "../baseline.json" with { type: "json" };

export type Tier = "haiku" | "sonnet" | "opus";

export interface Case {
  id: string;
  task: string;
  /** The lead role first, then supporting roles. Empty: no specialist needed. */
  specialists: string[];
  split: "dev" | "test";
  difficulty: number;
  sensitive: boolean;
  review: boolean;
}

/** What one method (Jev, Sonnet or the baseline) says about one task. `specialists` is empty when it suggests none. */
export interface Pick {
  specialists: string[];
  difficulty: number;
  sensitive: number;
  review: number;
}

export interface Thresholds {
  specialist: number;
  sensitive: number;
  review: number;
  /** Difficulty cut-offs for the tier; the sweep varies them. */
  tier?: { haikuBelow: number; opusFrom: number };
}

/** Starting values from the plan. The sweep script tries others. */
export const THRESHOLDS: Thresholds = { specialist: 0.6, sensitive: 0.7, review: 0.7 };
const TIER = { haikuBelow: 1.5, opusFrom: 2.5 };

/** What Jev said for one task: each role's probability, the difficulty score and the two yes/no probabilities. */
export interface Reading {
  specialist: Record<string, number>;
  difficulty: number;
  sensitive: number;
  review: number;
  /** The raw yes/no answers behind the reading, when the router asks one question per judgment. */
  features?: Record<string, number>;
}

/**
 * A pick from a reading: every role whose probability reaches the threshold. With `keepTop`, the most likely role
 * is kept as the lead when it reaches `leadMin` even if it is under the threshold.
 */
export function pickFromReading(r: Reading, minProbability: number, leadMin = 1): Pick {
  const ranked = Object.entries(r.specialist)
    .filter(([name]) => name !== "none")
    .sort((a, b) => b[1] - a[1]);
  const chosen = ranked.filter(([, p]) => p >= minProbability).map(([name]) => name);
  const lead = ranked[0];
  if (chosen.length === 0 && lead && lead[1] >= leadMin) chosen.push(lead[0]);
  return { specialists: chosen, difficulty: r.difficulty, sensitive: r.sensitive, review: r.review };
}

/** The plan's mapping: easy work goes to Haiku, hard or sensitive work to Opus, the rest to Sonnet. */
export function tierFor(
  difficulty: number,
  sensitive: number,
  sensitiveThreshold = THRESHOLDS.sensitive,
  bounds = TIER,
): Tier {
  if (difficulty >= bounds.opusFrom || sensitive >= sensitiveThreshold) return "opus";
  return difficulty < bounds.haikuBelow ? "haiku" : "sonnet";
}

export function labelPick(c: Case): Pick {
  return {
    specialists: c.specialists,
    difficulty: c.difficulty,
    sensitive: c.sensitive ? 1 : 0,
    review: c.review ? 1 : 0,
  };
}

const has = (task: string, words: readonly string[]) => words.some((w) => task.toLowerCase().includes(w));

export function baselinePick(task: string): Pick {
  const rows = baseline.specialist.filter((r) => has(task, r.words));
  const difficulty = has(task, baseline.hard) ? 3 : has(task, baseline.easy) ? 1 : 2;
  return {
    specialists: [...new Set(rows.map((r) => r.pick))],
    difficulty,
    sensitive: has(task, baseline.sensitive) ? 1 : 0,
    review: has(task, baseline.review) ? 1 : 0,
  };
}

export interface Metrics {
  cases: number;
  /** The label's lead role is among the suggestions (or both are empty). */
  leadHit: number;
  /** Suggested set equals the labelled set. */
  exactSet: number;
  /** Over all roles named: share of suggested roles that are labelled, and share of labelled roles suggested. */
  setPrecision: number;
  setRecall: number;
  /** Share of tasks where at least one role was suggested. */
  suggested: number;
  tierAgreement: number;
  tierTooLow: number;
  tierTooHigh: number;
  sensitive: { precision: number; recall: number };
  review: { precision: number; recall: number };
}

const ratio = (n: number, d: number) => (d === 0 ? 0 : Math.round((n / d) * 1000) / 1000);

function precisionRecall(pairs: readonly (readonly [boolean, boolean])[]) {
  const tp = pairs.filter(([truth, said]) => truth && said).length;
  const said = pairs.filter(([, s]) => s).length;
  const truth = pairs.filter(([t]) => t).length;
  return { precision: ratio(tp, said), recall: ratio(tp, truth) };
}

const rank: Record<Tier, number> = { haiku: 0, sonnet: 1, opus: 2 };

export function evaluate(cases: readonly Case[], picks: readonly Pick[], at: Thresholds = THRESHOLDS): Metrics {
  const rows = cases.map((c, i) => ({ c, p: picks[i] as Pick }));
  const same = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((v) => y.includes(v));
  let hits = 0;
  let said = 0;
  let truth = 0;
  for (const { c, p } of rows) {
    hits += p.specialists.filter((r) => c.specialists.includes(r)).length;
    said += p.specialists.length;
    truth += c.specialists.length;
  }
  const tiers = rows.map(({ c, p }) => ({
    want: tierFor(c.difficulty, c.sensitive ? 1 : 0, at.sensitive),
    got: tierFor(p.difficulty, p.sensitive, at.sensitive, at.tier),
  }));
  return {
    cases: rows.length,
    leadHit: ratio(
      rows.filter(({ c, p }) =>
        c.specialists[0] ? p.specialists.includes(c.specialists[0]) : p.specialists.length === 0,
      ).length,
      rows.length,
    ),
    exactSet: ratio(rows.filter(({ c, p }) => same(c.specialists, p.specialists)).length, rows.length),
    setPrecision: ratio(hits, said),
    setRecall: ratio(hits, truth),
    suggested: ratio(rows.filter(({ p }) => p.specialists.length > 0).length, rows.length),
    tierAgreement: ratio(tiers.filter((t) => t.want === t.got).length, tiers.length),
    tierTooLow: ratio(tiers.filter((t) => rank[t.got] < rank[t.want]).length, tiers.length),
    tierTooHigh: ratio(tiers.filter((t) => rank[t.got] > rank[t.want]).length, tiers.length),
    sensitive: precisionRecall(rows.map(({ c, p }) => [c.sensitive, p.sensitive >= at.sensitive] as const)),
    review: precisionRecall(rows.map(({ c, p }) => [c.review, p.review >= at.review] as const)),
  };
}
