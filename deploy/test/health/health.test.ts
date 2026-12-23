// Black-box health checks against compose.yaml here, with Docker: the indexer turns healthy after
// start-up and unhealthy when what it depends on stops answering, and OpenFGA's metrics answer only on its network.
// The two cases without Tap each wait out a 3-minute heartbeat, so the file takes about 10 minutes. HEALTH_STACK=1 turns it on.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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

function run(command: readonly string[]): string {
  const done = Bun.spawnSync([...command], { stderr: "pipe" });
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

beforeAll(() => {
  run([...COMPOSE, "up", "-d", "--wait", ...given]);
}, 15 * 60_000);

afterAll(() => {
  run([...COMPOSE, "down", "--volumes", "--remove-orphans"]);
});

describe("the indexer's health check", () => {
  test("is healthy after start-up", async () => {
    await becomes("indexer", "healthy", 60_000);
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

  // A frozen Tap keeps its connections open, so only its silence shows it.
  test.each([
    ["lost", "stop", "start"],
    ["frozen", "pause", "unpause"],
  ])(
    "a %s Tap turns the indexer unhealthy, and its return healthy again",
    async (_what, lose, back) => {
      run([...COMPOSE, lose, "tap"]);
      try {
        expect(await becomes("indexer", "unhealthy", STUCK_MS)).toBeLessThan(4.5 * 60_000);
      } finally {
        run([...COMPOSE, back, "tap"]);
      }
      await becomes("indexer", "healthy", 120_000);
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
