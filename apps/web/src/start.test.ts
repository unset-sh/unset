// How the web process starts and stops: a bad setting or a failed start ends it before it listens, agents' paths are
// never left to SvelteKit, and a stop lets the requests in flight finish.
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, test } from "vitest";
import { type ApiAnswer, problem, spawnWeb, startApi, startWeb, WEB } from "./test/built-web.ts";
import { AGENT_PATHS } from "#lib/server/agents/paths.ts";

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).toReversed()) await step();
});

/** The server's own files around a build whose handler is `handler`, for what the real build never does. */
function withHandler(handler: string): string {
  const folder = mkdtempSync(join(tmpdir(), "web-start-"));
  undo.push(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of ["server.ts", "package.json", "src"])
    cpSync(join(WEB, name), join(folder, name), { recursive: true });
  symlinkSync(join(WEB, "node_modules"), join(folder, "node_modules"));
  mkdirSync(join(folder, "build"));
  writeFileSync(join(folder, "build", "handler.js"), handler);
  return folder;
}

const listens = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });

type Web = Awaited<ReturnType<typeof spawnWeb>>;
const lines = (web: Web, event: string) =>
  web.log.text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.event === event);

describe("starting", () => {
  test("refused settings are all named, without their values, and nothing listens", async () => {
    const web = await spawnWeb({
      ORIGIN: undefined,
      REQUEST_DEADLINE_MS: "soon-enough",
      BACKEND_TLS_KEY_FILE: "/nonexistent/private-place",
      VALKEY_PASSWORD: "in-plain-sight",
    });
    undo.push(web.stop);
    expect(await web.exited).toBe(78);
    expect(await listens(web.port)).toBe(false);
    expect(lines(web, "config.invalid").map(({ key, reason }) => [key, reason])).toEqual([
      ["BACKEND_TLS_KEY", "unreadable"],
      ["ORIGIN", "missing"],
      ["REQUEST_DEADLINE_MS", "invalid"],
      ["VALKEY_PASSWORD", "forbidden_in_env"],
    ]);
    for (const value of ["soon-enough", "private-place", "in-plain-sight"]) expect(web.log.text).not.toContain(value);
  });

  test("a rule across settings is refused the same way", async () => {
    const web = await spawnWeb({ UNSET_ENV: "prod" });
    undo.push(web.stop);
    expect(await web.exited).toBe(78);
    expect(lines(web, "config.invalid")).toContainEqual({
      event: "config.invalid",
      key: "BACKEND_URL",
      reason: "invalid",
    });
  });

  test("an UNSET_ variable web does not read is named, and web starts", async () => {
    const web = await startWeb({ UNSET_OLD_NAME: "left-over" });
    undo.push(web.stop);
    expect(lines(web, "config.unknown_keys")).toEqual([{ event: "config.unknown_keys", keys: ["UNSET_OLD_NAME"] }]);
    expect(web.log.text).not.toContain("left-over");
  });

  test("a start that fails exits 1, listens to nothing and logs no message", async () => {
    const web = await spawnWeb({}, withHandler('throw new Error("cannot reach alice.example.com");'));
    undo.push(web.stop);
    expect(await web.exited).toBe(1);
    expect(await listens(web.port)).toBe(false);
    expect(lines(web, "error")).toHaveLength(1);
    expect(web.log.text).not.toContain("alice.example.com");
  });
});

test("without the handler for agents their paths answer 503, and every other path is SvelteKit's", async () => {
  const web = await startWeb({}, withHandler('export const handler = (req, res) => res.end("from SvelteKit");'));
  undo.push(web.stop);
  for (const [path, [method = "GET"]] of AGENT_PATHS) {
    const { status, body } = await web.call(path, { method });
    expect({ path, status, body }).toEqual({ path, status: 503, body: "service.unavailable\n" });
  }
  expect((await web.call("/mcp/other")).body).toBe("from SvelteKit");
});

describe("stopping", () => {
  /** Web with one request in flight, which the API answers only once `answer` is called. */
  async function busy(settings: Record<string, string> = {}) {
    let answer = (_: ApiAnswer) => {};
    let asked = () => {};
    const waiting = new Promise<void>((resolve) => (asked = resolve));
    const held = new Promise<ApiAnswer>((resolve) => (answer = resolve));
    const api = await startApi(() => (asked(), held));
    undo.push(api.stop);
    const web = await startWeb({ BACKEND_URL: api.url, ...settings });
    undo.push(web.stop);
    const inFlight = web.call("/.well-known/did.json").catch(() => undefined);
    await waiting;
    return { web, inFlight, answer };
  }

  test("the request in flight is answered, no new one is taken, and the process exits 0", async () => {
    const { web, inFlight, answer } = await busy();
    web.terminate();
    for (let tries = 0; await listens(web.port); tries += 1) expect(tries).toBeLessThan(1000);
    answer(problem(404, "not_found"));
    expect((await inFlight)?.status).toBe(404);
    expect(await web.exited).toBe(0);
  });

  // The API finishes what it has begun for 20 seconds, so web waits as long for its answer.
  test("a slow request is still answered after ten seconds", async () => {
    const { web, inFlight, answer } = await busy();
    web.terminate();
    await sleep(11_000);
    answer(problem(404, "not_found"));
    expect((await inFlight)?.status).toBe(404);
    expect(await web.exited).toBe(0);
  }, 30_000);

  test("a request that never ends is cut after the grace period, and the process exits 1", async () => {
    const { web, inFlight } = await busy({ SHUTDOWN_GRACE_MS: "1000" });
    web.terminate();
    expect(await web.exited).toBe(1);
    expect(await inFlight).toBeUndefined();
  }, 15_000);
});
