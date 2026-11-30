// Collects Jev's full answers for every labelled case in one call per case, for the decision head (`head.ts`).
// Run with Node (see run.ts). The key comes from OPENROUTER_API_KEY and is never printed.
// `node eval/run-full.ts [--split=all]` writes .agents/jev/data/jev-full-<date>.json: the model Jev reports, and for
// each case every answer with its whole probability distribution, so a later model version can be compared with it.
import { choice, noul, score } from "@typesafe-ai/sdk";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeClient } from "./client.ts";
import cases from "./cases.json" with { type: "json" };
import roleText from "../questions/roles.json" with { type: "json" };
import router from "../questions/router.json" with { type: "json" };
import { FEATURES } from "../questions/atomic.ts";
import type { Case } from "./score.ts";

const split = process.argv.find((a) => a.startsWith("--split="))?.slice(8) ?? "all";
const labelled = (cases.cases as Case[]).filter((c) => split === "all" || c.split === split);
const roles = Object.entries(roleText as Record<string, string>).filter(([name]) => name !== "note");
const model = process.env.JEV_MODEL ?? "jev-1.14";
const client = makeClient(model);

// Each question gets only what it needs: the task text. Nothing else about the repository or the labels is sent.
const questions = {
  // A yes/no per role. Counting roles happens in the head, not in Jev.
  ...Object.fromEntries(
    roles.map(([name, text]) => [
      `role_${name}`,
      noul(`Would the ${name} role be needed for part of this task, as the lead or as a helper? That role: ${text}`),
    ]),
  ),
  // Escape answers, so a task Jev cannot place has somewhere to go.
  none: noul("Is this task one that no specialist role is needed for, such as a question, a note or a one-line edit?"),
  insufficient: noul(
    "Is the task text too short or vague to tell which part of the product it changes? Answer yes when a person would have to ask what is meant.",
  ),
  // One choice among the roles, with the two escape options.
  lead: choice(router.specialist.instructions, {
    ...Object.fromEntries(roles),
    none: router.specialist.none,
    insufficient_evidence: "The task text is too vague to tell which role owns it.",
  }),
  // The router's judgments, one concrete question each.
  ...Object.fromEntries(FEATURES.map((f) => [`f_${f.id}`, noul(f.yes, { false: f.no })])),
  difficulty: score(router.difficulty.instructions, router.difficulty.levels),
  sensitive: noul(router.sensitive.instructions),
  review: noul(router.review.instructions),
};

const out: { id: string; answers: unknown }[] = [];
let reported = "";
let tokens = 0;
for (let i = 0; i < labelled.length; i += 4) {
  const batch = labelled.slice(i, i + 4);
  const results = await Promise.all(
    batch.map(async (c) => {
      const r = await client.systemOne({ state: { task: c.task.slice(0, 4000) }, questions });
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
