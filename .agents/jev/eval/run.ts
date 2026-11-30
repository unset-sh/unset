// Router spike runner. Run it with Node, not Bun: @typesafe-ai/sdk 0.7.0 fails on Bun 1.4.4 with "Body already used"
// (its bufferResponse reads a cloned body, which Bun counts as used). Node 22.18 or newer runs this file as it is.
// `node eval/run.ts --baseline` scores the static table offline.
// `node eval/run.ts` asks Jev the router questions for every labelled case and scores them against the same labels.
// The key is read from OPENROUTER_API_KEY and is never printed.
import { choice, noul, score, TypeSafeClient } from "@typesafe-ai/sdk";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import cases from "./cases.json" with { type: "json" };
import questions from "../questions/router.json" with { type: "json" };
import { baselinePick, evaluate, THRESHOLDS, type Case, type Pick } from "./score.ts";

const root = join(import.meta.dirname, "../../..");
const labelled = cases.cases as Case[];

/** Specialist name and description from each role's front matter, in file order, with `none` last. */
function roster(): Record<string, string> {
  const roles: Record<string, string> = {};
  const dir = join(root, ".agents/specialists/claude");
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()) {
    const front = readFileSync(join(dir, file), "utf8").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
    // A front-matter value is one line, bare or double-quoted.
    const field = (key: string) => {
      const raw = front.match(new RegExp(`^${key}: (.*)$`, "m"))?.[1]?.trim();
      return raw?.startsWith('"') ? (JSON.parse(raw) as string) : raw;
    };
    const name = field("name");
    const description = field("description");
    if (!name || !description) throw new Error(`${file}: front matter has no name and description`);
    roles[name] = description;
  }
  roles.none = questions.specialist.none;
  return roles;
}

async function askJev(roles: Record<string, string>, model: string): Promise<{ picks: Pick[]; tokens: number }> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("Set OPENROUTER_API_KEY in the environment (see README). Nothing was sent.");
  const client = new TypeSafeClient({
    apiKey,
    baseURL: process.env.JEV_BASE_URL ?? "https://openrouter.ai/api",
    defaultModel: model,
  });
  const set = {
    specialist: choice(questions.specialist.instructions, roles),
    difficulty: score(questions.difficulty.instructions, questions.difficulty.levels),
    sensitive: noul(questions.sensitive.instructions),
    review: noul(questions.review.instructions),
  };
  const picks: Pick[] = [];
  let tokens = 0;
  for (let i = 0; i < labelled.length; i += 4) {
    const batch = await Promise.all(
      labelled.slice(i, i + 4).map((c) => client.systemOne({ state: { task: c.task.slice(0, 4000) }, questions: set })),
    );
    for (const { answers, usage } of batch) {
      const probability = answers.specialist.probabilities[answers.specialist.choice] ?? 0;
      picks.push({
        specialist: probability >= THRESHOLDS.specialist ? answers.specialist.choice : null,
        difficulty: answers.difficulty.score,
        sensitive: answers.sensitive.noul,
        review: answers.review.noul,
      });
      tokens += usage.input_tokens ?? 0;
    }
  }
  return { picks, tokens };
}

const roles = roster();
const unknown = labelled.filter((c) => !(c.specialist in roles)).map((c) => `${c.id}: ${c.specialist}`);
if (unknown.length > 0) throw new Error(`Labels name roles that do not exist:\n${unknown.join("\n")}`);

const report: Record<string, unknown> = {
  baseline: evaluate(
    labelled,
    labelled.map((c) => baselinePick(c.task)),
  ),
};
if (!process.argv.includes("--baseline")) {
  const model = process.env.JEV_MODEL ?? "jev-1.14";
  const { picks, tokens } = await askJev(roles, model);
  report.jev = evaluate(labelled, picks);
  report.model = model;
  report.inputTokens = tokens;
  report.perCase = labelled.map((c, i) => ({ id: c.id, label: c.specialist, jev: picks[i]?.specialist ?? null }));
  const out = join(root, ".agents/artifacts", `jev-spike-${new Date().toISOString().slice(0, 10)}.json`);
  mkdirSync(join(root, ".agents/artifacts"), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  process.stdout.write(`Wrote ${out}\n`);
}
process.stdout.write(
  `${JSON.stringify({ baseline: report.baseline, jev: report.jev, inputTokens: report.inputTokens }, null, 2)}\n`,
);
