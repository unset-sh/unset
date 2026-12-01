// Installs the Jev router's pinned SDK when it is missing, so the prompt router can load. The router calls this on
// every prompt before it imports the SDK, because a SessionStart hook did not run in fresh cloud sessions. It runs on
// Node, which the router already needs, and finds Bun in PATH or in its usual install locations. A failure is written
// to .agents/artifacts/jev-sdk-install.log and returned as a reason; the router shows that reason as a systemMessage.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const jev = join(import.meta.dirname, "..");
const root = join(import.meta.dirname, "../../..");
const sdk = join(jev, "node_modules/@typesafe-ai/sdk");
const logFile = join(root, ".agents/artifacts/jev-sdk-install.log");

// The UserPromptSubmit hook is cut off after 30 seconds, so the install gets less than that.
const installTimeoutMs = 25000;

function log(line: string) {
  mkdirSync(join(root, ".agents/artifacts"), { recursive: true });
  appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
}

function findBun(): { path: string; version: string } | null {
  const candidates = [
    "bun",
    process.env.BUN_INSTALL && join(process.env.BUN_INSTALL, "bin/bun"),
    join(homedir(), ".bun/bin/bun"),
    "/usr/local/bin/bun",
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) return { path: candidate, version: probe.stdout.trim() };
  }
  return null;
}

// Returns null when the SDK is present or was installed, otherwise the reason it is not.
export function ensureSdk(): string | null {
  if (existsSync(sdk)) return null;
  const bun = findBun();
  if (!bun) {
    log("FAILED bun was not found on PATH or in its usual install locations");
    return "bun was not found on PATH or in its usual install locations";
  }
  const run = spawnSync(bun.path, ["install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: jev,
    encoding: "utf8",
    timeout: installTimeoutMs,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
  log(`bun ${bun.version} at ${bun.path}, exit ${run.status ?? run.signal}\n${output.slice(-2000)}`);
  if (run.status !== 0 || !existsSync(sdk)) {
    log("FAILED bun install did not produce the SDK");
    return `bun install exited ${run.status ?? run.signal}`;
  }
  log("installed @typesafe-ai/sdk");
  return null;
}
