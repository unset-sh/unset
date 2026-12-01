// Collects Jev's full answers for every labelled case in one call per case, for the decision head (`head.ts`).
// Run with Node (see run.ts). The key comes from OPENROUTER_API_KEY and is never printed.
// `node eval/run-full.ts [--split=all]` writes .agents/jev/data/jev-full-<date>.json: the model Jev reports, and for
// each case every answer with its whole probability distribution, so a later model version can be compared with it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeClient } from "./client.ts";
import cases from "./cases.json" with { type: "json" };
import { QUESTIONS } from "../questions/full.ts";
import type { Case } from "./score.ts";

const split = process.argv.find((a) => a.startsWith("--split="))?.slice(8) ?? "all";
const labelled = (cases.cases as Case[]).filter((c) => split === "all" || c.split === split);
const model = process.env.JEV_MODEL ?? "jev-1.14";
const client = makeClient(model);

const out: { id: string; answers: unknown }[] = [];
let reported = "";
let tokens = 0;
for (let i = 0; i < labelled.length; i += 4) {
  const batch = labelled.slice(i, i + 4);
  const results = await Promise.all(
    batch.map(async (c) => {
      const r = await client.systemOne({ state: { task: c.task.slice(0, 4000) }, questions: QUESTIONS });
      reported = r.model;
      tokens += r.usage.input_tokens ?? 0;
      return { id: c.id, answers: r.answers };
    }),
  );
  out.push(...results);
}
const dir = join(import.meta.dirname, "../data");
mkdirSync(dir, { recursive: true });
const file = join(dir, `jev-full-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(
  file,
  JSON.stringify(
    { requestedModel: model, reportedModel: reported, inputTokens: tokens, cases: out },
    (_k, v: unknown) => (typeof v === "number" ? Math.round(v * 1e5) / 1e5 : v),
  ),
);
process.stdout.write(`Wrote ${file}: ${out.length} cases, model ${reported}, ${tokens} input tokens\n`);
