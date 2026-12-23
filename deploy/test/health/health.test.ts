// Black-box health checks against compose.yaml here, with Docker: the indexer and the plugin worker turn healthy after
// start-up and unhealthy when what they depend on stops answering, and OpenFGA's metrics answer only on its network.
// The stuck cases wait out a 3-minute heartbeat, so the file takes about 5 minutes. HEALTH_STACK=1 turns it on.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.HEALTH_STACK !== "1")
  throw new Error("health.test.ts needs Docker: set HEALTH_STACK=1 (deploy/test/health/compose.yaml)");

// Named on every call: an inherited COMPOSE_PROJECT_NAME would otherwise choose whose volumes `down` removes.
const PROJECT = `unset-health-${crypto.randomUUID().slice(0, 8)}`;
const COMPOSE = ["docker", "compose", "-p", PROJECT, "-f", join(import.meta.dir, "compose.yaml")];
const BUN_IMAGE = "oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d";
/** An image named by HEALTH_API_IMAGE is the one to test, so one that is missing is not built in its place. */
const given = process.env.HEALTH_API_IMAGE ? ["--no-build"] : [];
const STUCK_MS = 5 * 60_000;
const keys = mkdtempSync(join(tmpdir(), "unset-health-"));
const env = { ...process.env, HEALTH_SIGNING_KEY_FILE: join(keys, "signing_key") };

function run(command: readonly string[]): string {
  const done = Bun.spawnSync([...command], { env, stderr: "pipe" });
  if (done.exitCode !== 0) throw new Error(`${command.join(" ")}: ${done.stderr.toString().slice(-2_000)}`);
  return done.stdout.toString().trim();
}

const status = (service: string) =>
  run(["docker", "inspect", "--format", "{{.State.Health.Status}}", `${PROJECT}-${service}-1`]);

async function becomes(service: string, wanted: string, withinMs: number): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < withinMs) {
    if (status(service) === wanted) return Date.now() - started;
    await Bun.sleep(2_000);
  }
  throw new Error(`${service} is ${status(service)}, not ${wanted}, after ${withinMs} ms`);
}

beforeAll(async () => {
  const { privateKey } = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
  writeFileSync(env.HEALTH_SIGNING_KEY_FILE, `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`);
  chmodSync(env.HEALTH_SIGNING_KEY_FILE, 0o644);
  run([...COMPOSE, "up", "-d", "--wait", ...given]);
}, 15 * 60_000);

afterAll(() => {
  try {
    run([...COMPOSE, "down", "--volumes", "--remove-orphans"]);
  } finally {
    rmSync(keys, { recursive: true, force: true });
  }
});

describe("worker health checks", () => {
  test("the indexer and the plugin worker are healthy after start-up", async () => {
    await becomes("indexer", "healthy", 60_000);
    await becomes("plugin-worker", "healthy", 60_000);
  }, 120_000);

  test("the indexer turns unhealthy at once when Postgres stops answering, and recovers", async () => {
    run(["docker", "pause", `${PROJECT}-postgres-1`]);
    try {
      await becomes("indexer", "unhealthy", 60_000);
    } finally {
      run(["docker", "unpause", `${PROJECT}-postgres-1`]);
    }
    await becomes("indexer", "healthy", 60_000);
  }, 150_000);

  test(
    "a lost Tap turns the indexer unhealthy, and a stuck queue turns the plugin worker unhealthy",
    async () => {
      run([...COMPOSE, "stop", "tap"]);
      run(["docker", "pause", `${PROJECT}-valkey-queue-1`]);
      try {
        const [indexer, worker] = await Promise.all([
          becomes("indexer", "unhealthy", STUCK_MS),
          becomes("plugin-worker", "unhealthy", STUCK_MS),
        ]);
        expect(indexer).toBeLessThan(4.5 * 60_000);
        expect(worker).toBeLessThan(4.5 * 60_000);
      } finally {
        run(["docker", "unpause", `${PROJECT}-valkey-queue-1`]);
        run([...COMPOSE, "start", "tap"]);
      }
      await Promise.all([becomes("indexer", "healthy", 120_000), becomes("plugin-worker", "healthy", 120_000)]);
    },
    STUCK_MS + 4 * 60_000,
  );
});

describe("openfga metrics", () => {
  test("answer on its internal network", () => {
    const body = run([
      "docker",
      "run",
      "--rm",
      "--network",
      `${PROJECT}_data`,
      BUN_IMAGE,
      "-e",
      "const r = await fetch('http://openfga:2112/metrics'); console.log(r.status, (await r.text()).includes('go_goroutines'))",
    ]);
    expect(body).toBe("200 true");
  }, 120_000);

  test("are not published to the host", () => {
    expect(run(["docker", "port", `${PROJECT}-openfga-1`])).toBe("");
  });
});
