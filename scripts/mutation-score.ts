// Prints a Stryker JSON report's mutation score as Markdown for the job summary, and fails when no mutant ran against
// the tests: Stryker's thresholds.break passes such a run, its score being NaN.
// Usage: bun scripts/mutation-score.ts <mutation.json> <title>

import { existsSync, readFileSync } from "node:fs";

type Report = { files: Record<string, { mutants: { status: string }[] }> };

const [path, title] = process.argv.slice(2);
if (path === undefined || title === undefined) throw new Error("Usage: bun scripts/mutation-score.ts <report> <title>");

const fail = (message: string): never => {
  process.stderr.write(`::error::${message}\n`);
  process.exit(1);
};

if (!existsSync(path)) fail(`No mutation report at ${path}: Stryker stopped before writing one. See Stryker's output.`);

const report = JSON.parse(readFileSync(path, "utf8")) as Report;
const statuses = Object.values(report.files).flatMap((file) => file.mutants.map((mutant) => mutant.status));
const count = (...wanted: string[]): number => statuses.filter((status) => wanted.includes(status)).length;
const detected = count("Killed", "Timeout");
const executed = detected + count("Survived");
const valid = executed + count("NoCoverage");

if (executed === 0) fail(`${title}: no mutant ran against the tests (${statuses.length} in the report).`);

const score = ((100 * detected) / valid).toFixed(2);
process.stdout.write(
  `## Mutation score, ${title}\n\n${score}% (${detected} of ${valid} mutants detected; ${executed} executed against the tests)\n`,
);
