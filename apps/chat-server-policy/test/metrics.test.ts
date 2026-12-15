// Synapse's metrics listener (deploy/services/synapse/homeserver.yaml), black-box against the root compose.yaml's `chat`
// profile with SYNAPSE_URL: it answers inside the container on port 9000, and nothing outside reaches it.
import { expect, test } from "bun:test";

const SYNAPSE = process.env.SYNAPSE_URL ?? "";
if (SYNAPSE === "") throw new Error("metrics.test.ts needs Synapse: set SYNAPSE_URL (root compose.yaml, profile chat)");
const CONTAINER = process.env.SYNAPSE_CONTAINER ?? "unset-fulltest-synapse-1";

const PROBE = `
import sys, urllib.request
body = urllib.request.urlopen("http://127.0.0.1:9000/_synapse/metrics", timeout=5).read().decode()
sys.stdout.write("ok" if "synapse_" in body or "python_info" in body else "no metrics")
`;

test("synapse serves prometheus metrics on port 9000 inside its network", () => {
  const run = Bun.spawnSync(["docker", "exec", CONTAINER, "/opt/synapse/bin/python", "-c", PROBE]);
  expect(run.stderr.toString()).toBe("");
  expect(run.stdout.toString()).toBe("ok");
});

test("the metrics port is not published to the host", async () => {
  const host = new URL(SYNAPSE);
  const reached = await fetch(`${host.protocol}//${host.hostname}:9000/_synapse/metrics`).then(
    () => true,
    () => false,
  );
  expect(reached).toBe(false);
  expect((await fetch(new URL("/health", SYNAPSE))).status).toBe(200);
});
