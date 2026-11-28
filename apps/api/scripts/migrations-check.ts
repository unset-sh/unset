// `bun run db:check`: fails when the Drizzle schemas (drizzle.config.ts `schema`) have changed without the migration
// Drizzle Kit would write for them, so a schema change cannot land without its migration. It runs Drizzle Kit's own
// `generate --output json` (drizzle-kit 1.0.0-rc.6) against a copy of the migrations folder; the committed folder
// is never written. Only the documented no_changes result with an unchanged copy is a pass.
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import config from "../drizzle.config.ts";

const root = join(import.meta.dirname, "..");
const out = join(root, config.out ?? "");
const contents = (dir: string) =>
  new Map(
    readdirSync(dir, { recursive: true })
      .map(String)
      .sort()
      .filter((file) => statSync(join(dir, file)).isFile())
      .map((file) => [
        file,
        createHash("sha256")
          .update(readFileSync(join(dir, file)))
          .digest("hex"),
      ]),
  );

const scratch = mkdtempSync(join(tmpdir(), "unset-drizzle-check-"));
try {
  const scratchOut = join(scratch, "migrations");
  cpSync(out, scratchOut, { recursive: true });
  const before = contents(scratchOut);
  const configFile = join(scratch, "drizzle.config.json");
  writeFileSync(configFile, JSON.stringify({ dialect: config.dialect, schema: config.schema, out: scratchOut }));
  const emptyEnv = join(scratch, "empty.env");
  writeFileSync(emptyEnv, "");
  const run = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      join(root, "node_modules/drizzle-kit/bin.js"),
      "generate",
      "--config",
      configFile,
      "--output",
      "json",
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        DOTENV_CONFIG_PATH: emptyEnv,
        DOTENV_CONFIG_QUIET: "true",
        DOTENV_CONFIG_DEBUG: undefined,
        DOTENV_KEY: undefined,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const after = contents(scratchOut);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (file) => before.get(file) !== after.get(file),
  );
  let unchanged = false;
  try {
    const result: unknown = JSON.parse(run.stdout.toString());
    unchanged = typeof result === "object" && result !== null && "status" in result && result.status === "no_changes";
  } catch {
    /* Invalid or non-JSON output fails closed. */
  }
  if (run.exitCode !== 0 || changed.length > 0 || !unchanged) {
    process.stderr.write(run.stdout.toString() + run.stderr.toString());
    process.stderr.write(
      changed.length > 0
        ? `The Drizzle schemas need a migration: run \`bun run db:generate --name <what>\` (would change ${changed.join(", ")}).\n`
        : "drizzle-kit generate failed.\n",
    );
    process.exitCode = 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
