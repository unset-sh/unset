// Router spike runner. Run it with Node, not Bun: @typesafe-ai/sdk 0.7.0 fails on Bun 1.4.4 with "Body already used"
// (its bufferResponse reads a cloned body, which Bun counts as used). Node 22.18 or newer runs this file as it is.
// `node eval/run.ts --baseline` scores the static table offline.
// `node eval/run.ts --variant=long|short|per-role|jobs|ens|hints|ens-hints|atomic|clean [--split=dev|test|all]` asks Jev the router questions for every labelled case and scores them against the same labels.
// The key is read from OPENROUTER_API_KEY and is never printed.
import { choice, noul, score } from "@typesafe-ai/sdk";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeClient } from "./client.ts";
import cases from "./cases.json" with { type: "json" };
import questions from "../questions/router.json" with { type: "json" };
import cleanRoles from "../questions/roles.json" with { type: "json" };
import { readingFromFeatures } from "./atomic.ts";
import { FEATURES } from "../questions/atomic.ts";
import { baselinePick, evaluate, pickFromReading, THRESHOLDS, type Case, type Reading } from "./score.ts";

const splitArg = process.argv.find((a) => a.startsWith("--split="))?.slice(8) ?? "dev";

const root = join(import.meta.dirname, "../../..");
const labelled = (cases.cases as Case[]).filter((c) => splitArg === "all" || c.split === splitArg);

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

/** Each specialist's job in the root guide's table, e.g. "An API route, operation, adapter, or Eden/OpenAPI contract change". */
function jobs(): Record<string, string> {
  const table = readFileSync(join(root, "AGENTS.md"), "utf8");
  return Object.fromEntries(
    [...table.matchAll(/^\| ([a-z-]+) +\| (.+?) +\|$/gm)].map((m) => [m[1] as string, m[2] as string]),
  );
}

type Variant = "long" | "short" | "per-role" | "jobs" | "ens" | "hints" | "ens-hints" | "atomic" | "clean";
const VARIANTS: readonly Variant[] = [
  "long",
  "short",
  "per-role",
  "jobs",
  "ens",
  "hints",
  "ens-hints",
  "atomic",
  "clean",
];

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
  const job = jobs();
  const perRole = Object.fromEntries(
    names.map((name) => [
      `role_${name}`,
      noul(
        variant === "jobs"
          ? `Does this task include this kind of work: ${job[name] ?? short[name] ?? ""}? Answer yes when the role would do part of the task, even as a helper.`
          : `Would the ${name} role be needed for part of this task, as the lead or as a helper? That role: ${short[name] ?? ""}`,
      ),
    ]),
  );
  const set = variant === "per-role" || variant === "jobs" ? { ...shared, ...perRole } : shared;

  // The choice variants. `hints` adds each role's job from the root guide to its description; `ens` asks twice, with
  // the options in the opposite order, and averages the probabilities, because Jev leans to the first option.
  const options =
    variant === "clean"
      ? Object.fromEntries([
          ...names.map((name) => [name, (cleanRoles as Record<string, string>)[name] ?? ""]),
          ["none", roles.none],
        ])
      : variant === "short"
        ? short
        : variant === "hints" || variant === "ens-hints"
          ? Object.fromEntries(
              Object.entries(roles).map(([name, text]) => [name, `${text} Typical jobs: ${job[name] ?? ""}`.trim()]),
            )
          : roles;
  const orders = variant === "ens" || variant === "ens-hints" ? [false, true] : [false];
  const choose = (reversed: boolean) => {
    const entries = Object.entries(options);
    return choice(questions.specialist.instructions, Object.fromEntries(reversed ? entries.reverse() : entries));
  };

  type Answers = Record<string, { noul?: number; score?: number; probabilities?: Record<string, number> }>;
  const readings: Reading[] = [];
  let tokens = 0;
  const readCase = async (c: Case): Promise<Reading> => {
    const state = { task: c.task.slice(0, 4000) };
    if (variant === "atomic") {
      // One yes/no per concrete judgment; the router's decision is made in code from the answers.
      const asked = Object.fromEntries(FEATURES.map((f) => [f.id, noul(f.yes, { false: f.no })]));
      const { answers, usage } = await client.systemOne({ state, questions: asked });
      tokens += usage.input_tokens ?? 0;
      const features = Object.fromEntries(FEATURES.map((f) => [f.id, (answers as Answers)[f.id]?.noul ?? 0]));
      return { ...readingFromFeatures(features), features };
    }
    if (variant === "per-role" || variant === "jobs") {
      const { answers, usage } = await client.systemOne({ state, questions: set });
      const a = answers as Answers;
      tokens += usage.input_tokens ?? 0;
      return {
        specialist: Object.fromEntries(names.map((name) => [name, a[`role_${name}`]?.noul ?? 0])),
        difficulty: a.difficulty?.score ?? 0,
        sensitive: a.sensitive?.noul ?? 0,
        review: a.review?.noul ?? 0,
      };
    }
    const runs = await Promise.all(
      orders.map((reversed, n) =>
        client.systemOne({
          state,
          questions: n === 0 ? { ...shared, specialist: choose(reversed) } : { specialist: choose(reversed) },
        }),
      ),
    );
    const first = runs[0]?.answers as Answers;
    const average: Record<string, number> = {};
    for (const run of runs) {
      tokens += run.usage.input_tokens ?? 0;
      for (const [name, p] of Object.entries((run.answers as Answers).specialist?.probabilities ?? {})) {
        average[name] = (average[name] ?? 0) + p / runs.length;
      }
    }
    return {
      specialist: average,
      difficulty: first.difficulty?.score ?? 0,
      sensitive: first.sensitive?.noul ?? 0,
      review: first.review?.noul ?? 0,
    };
  };
  for (let i = 0; i < labelled.length; i += 4) {
    readings.push(...(await Promise.all(labelled.slice(i, i + 4).map(readCase))));
  }
  return { readings, tokens };
}

const roles = roster();
const unknown = labelled.flatMap((c) => c.specialists.filter((r) => !(r in roles)).map((r) => `${c.id}: ${r}`));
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
  report.readings = labelled.map((c, i) => ({ id: c.id, label: c.specialists, ...readings[i] }));
  const out = join(
    root,
    ".agents/artifacts",
    `jev-spike-${variant}-${splitArg}-${new Date().toISOString().slice(0, 10)}.json`,
  );
  mkdirSync(join(root, ".agents/artifacts"), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  process.stdout.write(`Wrote ${out}\n`);
}
process.stdout.write(
  `${JSON.stringify({ variant: report.variant, baseline: report.baseline, jev: report.jev, inputTokens: report.inputTokens }, null, 2)}\n`,
);
