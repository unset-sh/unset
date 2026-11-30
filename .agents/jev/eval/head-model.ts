// The pieces of the decision head that both the evaluation (`head.ts`) and the prompt router (`../router/route.ts`) use.
import { FEATURES } from "../questions/atomic.ts";

/** One answer of Jev: a yes/no probability, a score, or a probability per option. */
export interface Answer {
  noul?: number;
  score?: number;
  probabilities?: Record<string, number>;
}
export type Answers = Record<string, Answer>;
export const noul = (a: Answers, k: string) => a[k]?.noul ?? 0;

export const logit = (p: number) =>
  Math.log(Math.min(Math.max(p, 0.01), 0.99) / (1 - Math.min(Math.max(p, 0.01), 0.99)));
export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
/** Ridge logistic regression by Newton steps; the intercept (last column of ones) is not penalised. */
export function fit(x: number[][], y: number[], lambda: number): number[] {
  const d = x[0]?.length ?? 0;
  let w = new Array<number>(d).fill(0);
  for (let it = 0; it < 30; it++) {
    const g = new Array<number>(d).fill(0);
    const h = Array.from({ length: d }, () => new Array<number>(d).fill(0));
    x.forEach((row, i) => {
      const p = sigmoid(row.reduce((s, v, j) => s + v * (w[j] as number), 0));
      for (let j = 0; j < d; j++) {
        g[j] = (g[j] as number) + (p - (y[i] as number)) * (row[j] as number);
        for (let k = 0; k < d; k++)
          (h[j] as number[])[k] =
            ((h[j] as number[])[k] as number) + p * (1 - p) * (row[j] as number) * (row[k] as number);
      }
    });
    for (let j = 0; j < d - 1; j++) {
      g[j] = (g[j] as number) + lambda * (w[j] as number);
      (h[j] as number[])[j] = ((h[j] as number[])[j] as number) + lambda;
    }
    const step = solve(h, g);
    w = w.map((v, j) => v - (step[j] as number));
    if (Math.max(...step.map(Math.abs)) < 1e-6) break;
  }
  return w;
}

/** Gaussian elimination with partial pivoting. */
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i] as number]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs((m[r] as number[])[c] as number) > Math.abs((m[p] as number[])[c] as number)) p = r;
    [m[c], m[p]] = [m[p] as number[], m[c] as number[]];
    const pivot = ((m[c] as number[])[c] as number) || 1e-9;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = ((m[r] as number[])[c] as number) / pivot;
      for (let k = c; k <= n; k++)
        (m[r] as number[])[k] = ((m[r] as number[])[k] as number) - f * ((m[c] as number[])[k] as number);
    }
  }
  return m.map((row, i) => (row[n] as number) / ((row[i] as number) || 1e-9));
}
export const predict = (w: number[], row: number[]) => sigmoid(row.reduce((s, v, j) => s + v * (w[j] as number), 0));

/** The inputs for one role: Jev's yes/no, its choice probability and the strongest feature question that maps to the role. */
export function roleRow(a: Answers, role: string): number[] {
  const mapped = FEATURES.filter((f) => f.roles.includes(role)).map((f) => noul(a, `f_${f.id}`));
  return [
    logit(noul(a, `role_${role}`)),
    logit(a.lead?.probabilities?.[role] ?? 0),
    mapped.length ? logit(Math.max(...mapped)) : -4.6,
    1,
  ];
}
export const noneRow = (a: Answers, top: number) => [
  logit(noul(a, "none")),
  logit(a.lead?.probabilities?.none ?? 0),
  logit(noul(a, "insufficient")),
  logit(top),
  1,
];
export const tierRow = (a: Answers) => [
  (a.difficulty?.score ?? 0) / 4,
  logit(noul(a, "sensitive")),
  logit(noul(a, "review")),
  logit(noul(a, "f_multi_area")),
  logit(noul(a, "f_new_capability")),
  logit(noul(a, "f_trivial")),
  logit(noul(a, "f_question")),
  1,
];

export interface Head {
  role: number[];
  none: number[];
  opus: number[];
  haiku: number[];
}
export interface Out {
  probs: Record<string, number>;
  none: number;
  opus: number;
  haiku: number;
}
/** The head's probabilities for one task, from Jev's answers. */
export function score(h: Head, a: Answers, roles: readonly string[]): Out {
  const probs = Object.fromEntries(roles.map((r) => [r, predict(h.role, roleRow(a, r))]));
  return {
    probs,
    none: predict(h.none, noneRow(a, Math.max(...Object.values(probs)))),
    opus: predict(h.opus, tierRow(a)),
    haiku: predict(h.haiku, tierRow(a)),
  };
}

/** What the head says, and how sure it is of the roles and of the tier. */
export function choose(o: Out, help: number) {
  const ranked = Object.entries(o.probs).sort((x, y) => y[1] - x[1]);
  const wantsNone = o.none >= 0.5;
  const tier: "haiku" | "sonnet" | "opus" = o.opus >= 0.5 ? "opus" : o.haiku >= 0.5 ? "haiku" : "sonnet";
  return {
    specialists: wantsNone ? [] : ranked.filter(([, p], i) => i === 0 || p >= help).map(([n]) => n),
    roleConf: wantsNone ? o.none : (ranked[0]?.[1] ?? 0),
    tier,
    tierConf: tier === "opus" ? o.opus : tier === "haiku" ? o.haiku : 1 - Math.max(o.opus, o.haiku),
  };
}
