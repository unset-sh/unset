// `bun run db:check`: fails when the Drizzle schemas (drizzle.config.ts `schema`) have changed without the migration
// Drizzle Kit would write for them, so a schema change cannot land without its migration. It runs Drizzle Kit's own
// `generate` (drizzle-kit 0.31.11) against a copy of the migrations folder and refuses any file it adds; the committed
// folder is never written.
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import config from "../drizzle.config.ts";

const root = join(import.meta.dirname, "..");
const out = join(root, config.out ?? "");
const listing = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();

const scratch = mkdtempSync(join(tmpdir(), "unset-drizzle-check-"));
try {
  cpSync(out, join(scratch, "migrations"), { recursive: true });
  const configFile = join(scratch, "drizzle.config.json");
  // Drizzle Kit reads `out` relative to the working directory, even when it is absolute.
  const scratchOut = relative(root, join(scratch, "migrations"));
  writeFileSync(configFile, JSON.stringify({ dialect: config.dialect, schema: config.schema, out: scratchOut }));
  const run = Bun.spawnSync(["bun", "--bun", "x", "drizzle-kit", "generate", "--config", configFile], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const added = listing(join(scratch, "migrations")).filter((file) => !listing(out).includes(file));
  // Drizzle Kit can exit 0 after an error, so only its own "nothing to do" line counts as a pass.
  const unchanged = run.stdout.toString().includes("No schema changes, nothing to migrate");
  if (run.exitCode !== 0 || added.length > 0 || !unchanged) {
    process.stderr.write(run.stdout.toString() + run.stderr.toString());
    process.stderr.write(
      added.length > 0
        ? `The Drizzle schemas need a migration: run \`bun run db:generate --name <what>\` (would add ${added.join(", ")}).\n`
        : "drizzle-kit generate failed.\n",
    );
    process.exitCode = 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
