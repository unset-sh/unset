// Each plugin container's limits, against real Docker (DOCKER_SOCKET, default /var/run/docker.sock), through the runner's
// own server: no network, host environment, secret, Docker socket or write; a deadline, a memory limit and cancel; only
// files of a pinned image; and nothing a plugin adds to a call passes on. The same through workerd isolates, with the
// backend read from the image. Fails, never skips, without Docker.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./docker.ts";
import { runnerServer } from "./server.ts";
import { createWorkerdRunner, type WorkerdRunner } from "./workerd.ts";

const docker = { socket: process.env.DOCKER_SOCKET ?? "/var/run/docker.sock" };
const RUN_JS = join(import.meta.dirname, "../../../packages/plugin-sdk/run.js");
const BASE = "oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a";
const images: Record<string, string> = {};
let server: ReturnType<typeof Bun.serve>;
let isolated: ReturnType<typeof Bun.serve>;
let isolates: WorkerdRunner;

/** Builds a fixture into an image the way a plugin's Dockerfile does, and answers its id (sha256:…). */
const build = async (fixture: string): Promise<string> => {
  const context = await mkdtemp(join(tmpdir(), "plugin-"));
  try {
    await cp(join(import.meta.dirname, "fixtures", fixture), join(context, "plugin"), { recursive: true });
    await cp(RUN_JS, join(context, "run.js"));
    await writeFile(join(context, "Dockerfile"), `FROM ${BASE}\nCOPY run.js /core/run.js\nCOPY plugin/ /plugin/\n`);
    const built = Bun.spawnSync(["docker", "build", "-q", context]);
    if (built.exitCode !== 0) throw new Error(`docker build failed: ${built.stderr.toString()}`);
    return built.stdout.toString().trim();
  } finally {
    await rm(context, { recursive: true, force: true });
  }
};

/** One run through the server's WebSocket, as the API makes it, answering each call with what it carried. */
const viaServer = (image: string, input: unknown, timeoutMs = 10_000, via = server) =>
  new Promise<{ outcome: unknown; calls: unknown[] }>((resolve) => {
    const calls: unknown[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${via.port}/run`);
    ws.onopen = () => ws.send(JSON.stringify({ type: "run", image, backend: "backend.js", input, timeoutMs }));
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { type: string; id?: number; outcome?: unknown };
      if (message.type === "call") {
        calls.push(message);
        ws.send(JSON.stringify({ type: "result", id: message.id, result: { ok: true, value: "answer" } }));
      }
      if (message.type === "outcome") resolve({ outcome: message.outcome, calls });
    };
  });

beforeAll(async () => {
  for (const fixture of ["escape", "hog", "forge"]) images[fixture] = await build(fixture);
  server = Bun.serve({ port: 0, ...runnerServer(docker) });
  isolates = await createWorkerdRunner();
  isolated = Bun.serve({ port: 0, ...runnerServer(docker, isolates) });
}, 120_000);
afterAll(async () => {
  await server?.stop(true);
  await isolated?.stop(true);
  await isolates?.close();
});

describe("a plugin container", () => {
  test("has no network, no host environment, secrets or Docker socket, and cannot write", async () => {
    process.env.PLUGIN_TEST_SECRET = "host-only";
    try {
      expect((await viaServer(images.escape ?? "", {})).outcome).toEqual({
        ok: true,
        value: {
          env: [],
          network: "refused",
          dns: "refused",
          writePackage: "refused",
          writeTmp: "refused",
          readHostSecret: "refused",
          dockerSocket: "refused",
          user: 65534,
        },
      });
    } finally {
      delete process.env.PLUGIN_TEST_SECRET;
    }
  });

  test("passes on only the operation and its input of each call, whatever else the plugin writes", async () => {
    const { outcome, calls } = await viaServer(images.forge ?? "", {});
    expect(outcome).toEqual({ ok: true, value: { ok: true, value: "answer" } });
    expect(calls).toEqual([{ type: "call", id: 1, operation: "profile.read@1", input: {} }]);
  });

  test("is killed at its deadline, stopped by its memory limit, and removed on cancel", async () => {
    const started = performance.now();
    expect((await viaServer(images.hog ?? "", { mode: "cpu" }, 2_000)).outcome).toEqual({
      ok: false,
      error: "timeout",
    });
    expect(performance.now() - started).toBeLessThan(6_000);
    expect((await viaServer(images.hog ?? "", { mode: "memory" })).outcome).toEqual({ ok: false, error: "crashed" });
    const controller = new AbortController();
    const pending = run(docker, {
      image: images.hog ?? "",
      backend: "backend.js",
      input: { mode: "cpu" },
      timeoutMs: 30_000,
      onCall: () => Promise.resolve(null),
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 500);
    expect(await pending).toEqual({ ok: false, error: "cancelled" });
    const left = Bun.spawnSync(["docker", "ps", "-aq", "--filter", "name=unset-plugin-"]).stdout.toString().trim();
    expect(left).toBe("");
  });

  test("files are read from a pinned image's package only", async () => {
    const file = (image: string, path: string) =>
      fetch(`http://127.0.0.1:${server.port}/files?${new URLSearchParams({ image, path }).toString()}`);
    expect(await (await file(images.escape ?? "", "manifest.json")).json()).toMatchObject({ name: "escape" });
    expect((await file(images.escape ?? "", "missing.json")).status).toBe(404);
    expect((await file(images.escape ?? "", "../core/run.js")).status).toBe(400);
    expect((await file("oven/bun:latest", "manifest.json")).status).toBe(404);
  });
});

describe("with workerd isolates", () => {
  test("runs the backend read from the plugin's image in an isolate, not a container", async () => {
    const { outcome, calls } = await viaServer(images.forge ?? "", {}, 10_000, isolated);
    expect(outcome).toEqual({ ok: true, value: { ok: true, value: "answer" } });
    expect(calls).toEqual([{ type: "call", id: 1, operation: "profile.read@1", input: {} }]);
    expect(isolates.processes()).toBe(1);
    const left = Bun.spawnSync(["docker", "ps", "-aq", "--filter", "name=unset-plugin-"]).stdout.toString().trim();
    expect(left).toBe("");
  });

  test("gives the isolate no network, host environment, file or socket", async () => {
    const { outcome } = await viaServer(images.escape ?? "", {}, 10_000, isolated);
    expect(outcome).toMatchObject({
      ok: true,
      value: { env: [], network: "refused", dns: "refused", readHostSecret: "refused", dockerSocket: "refused" },
    });
  });

  test("runs a module the API carries, named by its package, with no image at all", async () => {
    const module = await Bun.file(join(import.meta.dirname, "fixtures/forge/backend.js")).text();
    const carried = (via: typeof server) =>
      new Promise<unknown>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${via.port}/run`);
        ws.onopen = () =>
          ws.send(JSON.stringify({ type: "run", plugin: "c".repeat(64), module, input: {}, timeoutMs: 5_000 }));
        ws.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as { type: string; id?: number; outcome?: unknown };
          if (message.type === "call")
            ws.send(JSON.stringify({ type: "result", id: message.id, result: { ok: true, value: "answer" } }));
          if (message.type === "outcome") resolve(message.outcome);
        };
        ws.onclose = (event) => resolve(event.code);
      });
    expect(await carried(isolated)).toEqual({ ok: true, value: { ok: true, value: "answer" } });
    // Containers never run a carried module.
    expect(await carried(server)).toBe(1003);
  });

  test("answers unavailable for an image that is not pinned", async () => {
    expect((await viaServer("oven/bun:latest", {}, 10_000, isolated)).outcome).toEqual({
      ok: false,
      error: "unavailable",
    });
  });
});
