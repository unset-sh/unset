// Router spike runner. Run it with Node, not Bun: @typesafe-ai/sdk 0.7.0 fails on Bun 1.4.4 with "Body already used"
// (its bufferResponse reads a cloned body, which Bun counts as used). Node 22.18 or newer runs this file as it is.
// `node eval/run.ts --baseline` scores the static table offline.
// `node eval/run.ts --variant=long|short|per-role` asks Jev the router questions for every labelled case and scores them against the same labels.
// The key is read from OPENROUTER_API_KEY and is never printed.
import { choice, noul, score } from "@typesafe-ai/sdk";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeClient } from "./client.ts";
import cases from "./cases.json" with { type: "json" };
import questions from "../questions/router.json" with { type: "json" };
import { baselinePick, evaluate, pickFromReading, THRESHOLDS, type Case, type Reading } from "./score.ts";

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

type Variant = "long" | "short" | "per-role";
const VARIANTS: readonly Variant[] = ["long", "short", "per-role"];

/** The first sentence of a role's description. */
const firstSentence = (text: string) => text.split(/(?<=\.)\s/)[0] ?? text;

/** Ask Jev the router questions for every case. The variants differ only in how the specialist is asked. */
async function askJev(
  roles: Record<string, string>,
  model: string,
  variant: Variant,
): Promise<{ readings: Reading[]; tokens: number }> {
  const client = makeClient(model);
  const short = Object.fromEntries(Object.entries(roles).map(([name, text]) => [name, firstSentence(text)]));
  const shared = {
    difficulty: score(questions.difficulty.instructions, questions.difficulty.levels),
    sensitive: noul(questions.sensitive.instructions),
    review: noul(questions.review.instructions),
  };
  const names = Object.keys(roles).filter((name) => name !== "none");
  // One yes/no per role. A task that fits no role scores low on all of them.
  const perRole = Object.fromEntries(
    names.map((name) => [
      `role_${name}`,
      noul(`Is this task mainly the job of the ${name} role? That role: ${short[name] ?? ""}`),
    ]),
  );
  const set =
    variant === "per-role"
      ? { ...shared, ...perRole }
      : { ...shared, specialist: choice(questions.specialist.instructions, variant === "long" ? roles : short) };

  const readings: Reading[] = [];
  let tokens = 0;
  for (let i = 0; i < labelled.length; i += 4) {
    const batch = await Promise.all(
      labelled.slice(i, i + 4).map((c) => client.systemOne({ state: { task: c.task.slice(0, 4000) }, questions: set })),
    );
    for (const { answers, usage } of batch) {
      const a = answers as Record<string, { noul?: number; score?: number; probabilities?: Record<string, number> }>;
      readings.push({
        specialist:
          variant === "per-role"
            ? Object.fromEntries(names.map((name) => [name, a[`role_${name}`]?.noul ?? 0]))
            : (a.specialist?.probabilities ?? {}),
        difficulty: a.difficulty?.score ?? 0,
        sensitive: a.sensitive?.noul ?? 0,
        review: a.review?.noul ?? 0,
      });
      tokens += usage.input_tokens ?? 0;
    }
  }
  return { readings, tokens };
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
  const variant = (process.argv.find((a) => a.startsWith("--variant="))?.slice(10) ?? "long") as Variant;
  if (!VARIANTS.includes(variant)) throw new Error(`--variant must be one of ${VARIANTS.join(", ")}`);
  const { readings, tokens } = await askJev(roles, model, variant);
  report.jev = evaluate(
    labelled,
    readings.map((r) => pickFromReading(r, THRESHOLDS.specialist)),
  );
  report.model = model;
  report.variant = variant;
  report.inputTokens = tokens;
  // The raw probabilities let `node eval/sweep.ts` try other thresholds without calling Jev again.
  report.readings = labelled.map((c, i) => ({ id: c.id, label: c.specialist, ...readings[i] }));
  const out = join(root, ".agents/artifacts", `jev-spike-${variant}-${new Date().toISOString().slice(0, 10)}.json`);
  mkdirSync(join(root, ".agents/artifacts"), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  process.stdout.write(`Wrote ${out}\n`);
}
process.stdout.write(
  `${JSON.stringify({ variant: report.variant, baseline: report.baseline, jev: report.jev, inputTokens: report.inputTokens }, null, 2)}\n`,
);
