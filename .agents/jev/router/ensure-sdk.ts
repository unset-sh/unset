// Session-start check: installs the Jev router's pinned SDK when it is missing, so the prompt router can load.
// Runs on plain Node (the router's own runtime) because Node is always on the hook's PATH; Bun is located by
// trying known install paths. Any failure is written to .agents/artifacts/jev-sdk-install.log and shown to the user
// as a systemMessage. It never blocks the session: it exits 0 in every case.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const jev = join(import.meta.dirname, "..");
const root = join(import.meta.dirname, "../../..");
const sdk = join(jev, "node_modules/@typesafe-ai/sdk");
const logFile = join(root, ".agents/artifacts/jev-sdk-install.log");

function log(line) {
  mkdirSync(join(root, ".agents/artifacts"), { recursive: true });
  appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
}

function findBun() {
  const candidates = [
    "bun",
    process.env.BUN_INSTALL && join(process.env.BUN_INSTALL, "bin/bun"),
    join(homedir(), ".bun/bin/bun"),
    "/usr/local/bin/bun",
  ].filter(Boolean);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) return { path: candidate, version: probe.stdout.trim() };
  }
  return null;
}

function fail(reason) {
  log(`FAILED ${reason}`);
  process.stdout.write(
    `${JSON.stringify({ systemMessage: `Jev router SDK not installed: ${reason}. Details: .agents/artifacts/jev-sdk-install.log` })}\n`,
  );
}

if (!existsSync(sdk)) {
  const bun = findBun();
  if (!bun) {
    fail("bun was not found on PATH or in its usual install locations");
  } else {
    const run = spawnSync(bun.path, ["install", "--frozen-lockfile", "--ignore-scripts"], {
      cwd: jev,
      encoding: "utf8",
      timeout: 120000,
    });
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
    log(`bun ${bun.version} at ${bun.path}, exit ${run.status ?? run.signal}\n${output.slice(-2000)}`);
    if (run.status !== 0 || !existsSync(sdk)) {
      fail(`bun install exited ${run.status ?? run.signal}`);
    } else {
      log("installed @typesafe-ai/sdk");
    }
  }
}
