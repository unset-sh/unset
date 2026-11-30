// A small decision head fitted over Jev's saved answers (`node eval/head.ts [--test]`; Bun or Node, no calls to Jev).
// Jev judges; this code decides. The head is a pooled logistic regression (one weight set shared by all roles) over
// each role's Jev probabilities, a second one for "no role needed" and two for the model tier. It is fitted on dev
// only: the ridge strength, the helper threshold and the confidence gate are chosen on out-of-fold dev predictions.
// A decision below the gate falls back to Sonnet's pick. The test split is scored only with --test, once.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import cases from "./cases.json" with { type: "json" };
import sonnetPicks from "./sonnet.json" with { type: "json" };
import { FEATURES } from "../questions/atomic.ts";
import { baselinePick, evaluate, pickFromReading, tierFor, type Case, type Metrics, type Pick } from "./score.ts";

const all = cases.cases as Case[];
const dataDir = join(import.meta.dirname, "../data");
const file = readdirSync(dataDir)
  .filter((f) => f.startsWith("jev-full-"))
  .sort()
  .at(-1);
if (!file) throw new Error("No data/jev-full-*.json. Run eval/run-full.ts first.");
const data = JSON.parse(readFileSync(join(dataDir, file), "utf8")) as {
  reportedModel: string;
  cases: {
    id: string;
    answers: Record<string, { noul?: number; score?: number; probabilities?: Record<string, number> }>;
  }[];
};

const logit = (p: number) => Math.log(Math.min(Math.max(p, 0.01), 0.99) / (1 - Math.min(Math.max(p, 0.01), 0.99)));
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
const roles = Object.keys(data.cases[0]?.answers ?? {})
  .filter((k) => k.startsWith("role_"))
  .map((k) => k.slice(5));

/** Ridge logistic regression by Newton steps; the intercept (last column of ones) is not penalised. */
function fit(x: number[][], y: number[], lambda: number): number[] {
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
const predict = (w: number[], row: number[]) => sigmoid(row.reduce((s, v, j) => s + v * (w[j] as number), 0));

type Answers = (typeof data.cases)[number]["answers"];
const noul = (a: Answers, k: string) => a[k]?.noul ?? 0;
const byId = new Map(data.cases.map((c) => [c.id, c.answers]));
const sonnet = new Map(
  (sonnetPicks as { id: string; specialists: string[]; difficulty: number; sensitive: boolean; review: boolean }[]).map(
    (s) => [s.id, s],
  ),
);

/** The inputs for one role: Jev's yes/no, its choice probability and the strongest feature question that maps to the role. */
function roleRow(a: Answers, role: string): number[] {
  const mapped = FEATURES.filter((f) => f.roles.includes(role)).map((f) => noul(a, `f_${f.id}`));
  return [
    logit(noul(a, `role_${role}`)),
    logit(a.lead?.probabilities?.[role] ?? 0),
    mapped.length ? logit(Math.max(...mapped)) : -4.6,
    1,
  ];
}
const noneRow = (a: Answers, top: number) => [
  logit(noul(a, "none")),
  logit(a.lead?.probabilities?.none ?? 0),
  logit(noul(a, "insufficient")),
  logit(top),
  1,
];
const tierRow = (a: Answers) => [
  (a.difficulty?.score ?? 0) / 4,
  logit(noul(a, "sensitive")),
  logit(noul(a, "review")),
  logit(noul(a, "f_multi_area")),
  logit(noul(a, "f_new_capability")),
  logit(noul(a, "f_trivial")),
  logit(noul(a, "f_question")),
  1,
];
const wantTier = (c: Case) => tierFor(c.difficulty, c.sensitive ? 1 : 0);

interface Head {
  role: number[];
  none: number[];
  opus: number[];
  haiku: number[];
}
interface Params {
  lambda: number;
}

function train(rows: Case[], p: Params): Head {
  const xr: number[][] = [];
  const yr: number[] = [];
  for (const c of rows)
    for (const r of roles) {
      xr.push(roleRow(byId.get(c.id) as Answers, r));
      yr.push(c.specialists.includes(r) ? 1 : 0);
    }
  const role = fit(xr, yr, p.lambda);
  const top = (c: Case) => Math.max(...roles.map((r) => predict(role, roleRow(byId.get(c.id) as Answers, r))));
  const none = fit(
    rows.map((c) => noneRow(byId.get(c.id) as Answers, top(c))),
    rows.map((c) => (c.specialists.length === 0 ? 1 : 0)),
    p.lambda * 3,
  );
  const t = rows.map((c) => tierRow(byId.get(c.id) as Answers));
  return {
    role,
    none,
    opus: fit(
      t,
      rows.map((c) => (wantTier(c) === "opus" ? 1 : 0)),
      p.lambda,
    ),
    haiku: fit(
      t,
      rows.map((c) => (wantTier(c) === "haiku" ? 1 : 0)),
      p.lambda,
    ),
  };
}

interface Out {
  probs: Record<string, number>;
  none: number;
  opus: number;
  haiku: number;
}
function apply(h: Head, c: Case): Out {
  const a = byId.get(c.id) as Answers;
  const probs = Object.fromEntries(roles.map((r) => [r, predict(h.role, roleRow(a, r))]));
  return {
    probs,
    none: predict(h.none, noneRow(a, Math.max(...Object.values(probs)))),
    opus: predict(h.opus, tierRow(a)),
    haiku: predict(h.haiku, tierRow(a)),
  };
}

const TIER_DIFFICULTY = { haiku: 1, sonnet: 2, opus: 3.5 } as const;
function decide(
  o: Out,
  help: number,
  gate: { role: number; tier: number },
  c: Case,
): Pick & { fell: { role: boolean; tier: boolean } } {
  const s = sonnet.get(c.id) as { specialists: string[]; difficulty: number; sensitive: boolean; review: boolean };
  const ranked = Object.entries(o.probs).sort((x, y) => y[1] - x[1]);
  const wantsNone = o.none >= 0.5;
  const roleConf = wantsNone ? o.none : (ranked[0]?.[1] ?? 0);
  const roleFell = roleConf < gate.role;
  const picked = wantsNone ? [] : ranked.filter(([, p], i) => i === 0 || p >= help).map(([n]) => n);
  const tier = o.opus >= 0.5 ? "opus" : o.haiku >= 0.5 ? "haiku" : "sonnet";
  const tierConf = tier === "opus" ? o.opus : tier === "haiku" ? o.haiku : 1 - Math.max(o.opus, o.haiku);
  const tierFell = tierConf < gate.tier;
  const sonnetTier = tierFor(s.difficulty, s.sensitive ? 1 : 0);
  return {
    specialists: roleFell ? s.specialists : picked,
    difficulty: TIER_DIFFICULTY[tierFell ? sonnetTier : tier],
    sensitive: 0,
    review: 0,
    fell: { role: roleFell, tier: tierFell },
  };
}

const dev = all.filter((c) => c.split === "dev");
const test = all.filter((c) => c.split === "test");
const fold = (i: number) => i % 5;
const oof = (p: Params): Out[] =>
  dev.map((c, i) =>
    apply(
      train(
        dev.filter((_, j) => fold(j) !== fold(i)),
        p,
      ),
      c,
    ),
  );
const logLoss = (outs: Out[]) =>
  -outs.reduce(
    (s, o, i) =>
      s +
      Math.log(
        Math.max(
          1e-6,
          Math.max(
            ...Object.entries(o.probs)
              .filter(([r]) => (dev[i] as Case).specialists[0] === r)
              .map(([, p]) => p),
            1e-6,
          ),
        ),
      ),
    0,
  ) / outs.length;

// 1. Ridge strength: the lowest out-of-fold loss on the lead role.
const lambdas = [0.3, 1, 3, 10, 30];
const best = lambdas
  .map((lambda) => ({ lambda, loss: logLoss(oof({ lambda })) }))
  .sort((a, b) => a.loss - b.loss)[0] as { lambda: number; loss: number };
const folds = oof(best);
const m = (rows: Case[], picks: Pick[]): Metrics => evaluate(rows, picks);
const sonnetPick = (c: Case): Pick => {
  const s = sonnet.get(c.id) as { specialists: string[]; difficulty: number; sensitive: boolean; review: boolean };
  return {
    specialists: s.specialists,
    difficulty: s.difficulty,
    sensitive: s.sensitive ? 1 : 0,
    review: s.review ? 1 : 0,
  };
};

// 2. Helper threshold and gates: the rule is fixed in advance, the numbers come from dev. The helper threshold
// maximises the exact set. The gate is the smallest confidence at which the combined pick is at least as good as
// blind Sonnet on dev (exact set and tier), by the smallest share of tasks sent to Sonnet.
const helps = [0.2, 0.3, 0.4, 0.5, 0.6];
const help = helps
  .map((h) => ({
    h,
    e: m(
      dev,
      folds.map((o, i) => decide(o, h, { role: 0, tier: 0 }, dev[i] as Case)),
    ).exactSet,
  }))
  .sort((a, b) => b.e - a.e)[0] as { h: number; e: number };
const sonnetDev = m(dev, dev.map(sonnetPick));
const grid = [0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
const curve = grid.map((g) => {
  const picks = folds.map((o, i) => decide(o, help.h, { role: g, tier: g }, dev[i] as Case));
  return {
    gate: g,
    fallback: picks.filter((p) => p.fell.role).length / dev.length,
    tierFallback: picks.filter((p) => p.fell.tier).length / dev.length,
    ...m(dev, picks),
  };
});
// Fixed before the test split was read: the smallest gate at which the combined pick is within three points of
// blind Sonnet on dev on lead hit, exact set and tier agreement.
const within = (r: Metrics) =>
  r.leadHit >= sonnetDev.leadHit - 0.03 &&
  r.exactSet >= sonnetDev.exactSet - 0.03 &&
  r.tierAgreement >= sonnetDev.tierAgreement - 0.03;
const chosen = curve.find(within) ?? null;

/** Coverage and accuracy where the head answers on its own: the head's lead hit and Sonnet's on the same tasks. */
function coverage(rows: Case[], heads: Out[], gate: number) {
  const kept = rows.filter((c, i) => !decide(heads[i] as Out, help.h, { role: gate, tier: gate }, c).fell.role);
  const ids = new Set(kept.map((c) => c.id));
  const own = (picks: Pick[]) =>
    m(
      kept,
      picks.filter((_, i) => ids.has((rows[i] as Case).id)),
    ).leadHit;
  const headPicks = rows.map((c, i) => decide(heads[i] as Out, help.h, { role: 0, tier: 0 }, c));
  return {
    gate,
    covered: kept.length / rows.length,
    headLeadHitWhereCovered: kept.length ? own(headPicks) : null,
    sonnetLeadHitSameTasks: kept.length ? own(rows.map(sonnetPick)) : null,
  };
}

const report: Record<string, unknown> = {
  model: data.reportedModel,
  file,
  lambda: best.lambda,
  helperThreshold: help.h,
  devSonnet: sonnetDev,
  devKeyword: m(
    dev,
    dev.map((c) => baselinePick(c.task)),
  ),
  devJevRaw: m(
    dev,
    dev.map((c) =>
      pickFromReading(
        {
          specialist: Object.fromEntries(roles.map((r) => [r, noul(byId.get(c.id) as Answers, `role_${r}`)])),
          difficulty: byId.get(c.id)?.difficulty?.score ?? 0,
          sensitive: noul(byId.get(c.id) as Answers, "sensitive"),
          review: 0,
        },
        0.2,
        0.05,
      ),
    ),
  ),
  devCurveOutOfFold: curve,
  devCoverage: grid.map((g) => coverage(dev, folds, g)),
  chosenGate: chosen?.gate ?? "none within three points of Sonnet on dev",
};
if (process.argv.includes("--test")) {
  const head = train(dev, best);
  const gate = chosen?.gate ?? 1;
  const picks = test.map((c) => decide(apply(head, c), help.h, { role: gate, tier: gate }, c));
  report.test = {
    gate,
    sonnet: m(test, test.map(sonnetPick)),
    keyword: m(
      test,
      test.map((c) => baselinePick(c.task)),
    ),
    headAlone: m(
      test,
      test.map((c) => decide(apply(head, c), help.h, { role: 0, tier: 0 }, c)),
    ),
    headWithSonnetFallback: m(test, picks),
    fellBackToSonnet: picks.filter((p) => p.fell.role).length / test.length,
    curve: grid.map((g) => ({
      ...coverage(
        test,
        test.map((c) => apply(head, c)),
        g,
      ),
      ...m(
        test,
        test.map((c) => decide(apply(head, c), help.h, { role: g, tier: g }, c)),
      ),
    })),
  };
}
process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
