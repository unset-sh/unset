// Pure scoring for the router spike: tier mapping, the static baseline and the agreement numbers.
import baseline from "../baseline.json" with { type: "json" };

export type Tier = "haiku" | "sonnet" | "opus";

export interface Case {
  id: string;
  task: string;
  specialist: string;
  difficulty: number;
  sensitive: boolean;
  review: boolean;
}

/** What one method (Jev or the baseline) says about one task. `specialist` is null when it declines to suggest. */
export interface Pick {
  specialist: string | null;
  difficulty: number;
  sensitive: number;
  review: number;
}

export const THRESHOLDS = { specialist: 0.6, sensitive: 0.7, review: 0.7, haikuBelow: 1.5, opusFrom: 2.5 } as const;

/** The plan's mapping: easy work goes to Haiku, hard or sensitive work to Opus, the rest to Sonnet. */
export function tierFor(difficulty: number, sensitive: number): Tier {
  if (difficulty >= THRESHOLDS.opusFrom || sensitive >= THRESHOLDS.sensitive) return "opus";
  return difficulty < THRESHOLDS.haikuBelow ? "haiku" : "sonnet";
}

export function labelPick(c: Case): Pick {
  return {
    specialist: c.specialist,
    difficulty: c.difficulty,
    sensitive: c.sensitive ? 1 : 0,
    review: c.review ? 1 : 0,
  };
}

const has = (task: string, words: readonly string[]) => words.some((w) => task.toLowerCase().includes(w));

export function baselinePick(task: string): Pick {
  const row = baseline.specialist.find((r) => has(task, r.words));
  const difficulty = has(task, baseline.hard) ? 3 : has(task, baseline.easy) ? 1 : 2;
  return {
    specialist: row?.pick ?? "none",
    difficulty,
    sensitive: has(task, baseline.sensitive) ? 1 : 0,
    review: has(task, baseline.review) ? 1 : 0,
  };
}

export interface Metrics {
  cases: number;
  specialistAccuracy: number;
  specialistSuggested: number;
  specialistAccuracyWhenSuggested: number;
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

export function evaluate(cases: readonly Case[], picks: readonly Pick[]): Metrics {
  const rows = cases.map((c, i) => ({ c, p: picks[i] as Pick }));
  const suggested = rows.filter(({ p }) => p.specialist !== null);
  const right = (r: (typeof rows)[number]) => r.p.specialist === r.c.specialist;
  const tiers = rows.map(({ c, p }) => ({
    want: tierFor(c.difficulty, c.sensitive ? 1 : 0),
    got: tierFor(p.difficulty, p.sensitive),
  }));
  return {
    cases: rows.length,
    specialistAccuracy: ratio(rows.filter(right).length, rows.length),
    specialistSuggested: ratio(suggested.length, rows.length),
    specialistAccuracyWhenSuggested: ratio(suggested.filter(right).length, suggested.length),
    tierAgreement: ratio(tiers.filter((t) => t.want === t.got).length, tiers.length),
    tierTooLow: ratio(tiers.filter((t) => rank[t.got] < rank[t.want]).length, tiers.length),
    tierTooHigh: ratio(tiers.filter((t) => rank[t.got] > rank[t.want]).length, tiers.length),
    sensitive: precisionRecall(rows.map(({ c, p }) => [c.sensitive, p.sensitive >= THRESHOLDS.sensitive] as const)),
    review: precisionRecall(rows.map(({ c, p }) => [c.review, p.review >= THRESHOLDS.review] as const)),
  };
}
