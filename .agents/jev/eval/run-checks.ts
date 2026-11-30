// Rule-check experiment. For each case, ask Jev one yes/no question: does this subject break this rule?
// `--variant=evidence` puts the documentation or principle text in the state with the rule; `--variant=bare` gives
// only the rule, to show whether the quoted evidence helps. Run with Node 22.18 or newer (see run.ts).
import { noul } from "@typesafe-ai/sdk";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeClient } from "./client.ts";
import checks from "./checks.json" with { type: "json" };
import { evaluateChecks, type RuleCase } from "./checks-score.ts";

const root = join(import.meta.dirname, "../../..");
const cases = checks.cases as RuleCase[];
const rules = checks.rules as Record<string, { rule: string; source: string; evidence: string }>;

const question = noul(
  "Does the subject clearly break the rule? Answer yes only if the subject does what the rule says to avoid or leaves out what it requires. Answer no if the subject follows the rule or the rule does not apply to it.",
);

const variant = process.argv.find((a) => a.startsWith("--variant="))?.slice(10) ?? "evidence";
if (variant !== "evidence" && variant !== "bare") throw new Error("--variant must be evidence or bare");
const model = process.env.JEV_MODEL ?? "jev-1.14";
const client = makeClient(model);

const probabilities: number[] = [];
let tokens = 0;
for (let i = 0; i < cases.length; i += 4) {
  const batch = await Promise.all(
    cases.slice(i, i + 4).map((c) => {
      const rule = rules[c.rule];
      if (!rule) throw new Error(`${c.id}: unknown rule ${c.rule}`);
      const state =
        variant === "evidence"
          ? { rule: rule.rule, documentation: rule.evidence, subject: c.subject }
          : { rule: rule.rule, subject: c.subject };
      return client.systemOne({ state, questions: { breaks: question } });
    }),
  );
  for (const { answers, usage } of batch) {
    probabilities.push(answers.breaks.noul);
    tokens += usage.input_tokens ?? 0;
  }
}

const sweep = [0.3, 0.5, 0.7].map((t) => evaluateChecks(cases, probabilities, t));
const out = join(root, ".agents/artifacts", `jev-checks-${variant}-${new Date().toISOString().slice(0, 10)}.json`);
mkdirSync(join(root, ".agents/artifacts"), { recursive: true });
writeFileSync(
  out,
  JSON.stringify(
    {
      variant,
      model,
      inputTokens: tokens,
      sweep,
      readings: cases.map((c, i) => ({ id: c.id, breaks: c.breaks, probability: probabilities[i] })),
    },
    null,
    2,
  ),
);
process.stdout.write(`Wrote ${out}\n${JSON.stringify({ variant, inputTokens: tokens, sweep }, null, 2)}\n`);
