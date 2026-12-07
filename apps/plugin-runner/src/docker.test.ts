// The runner against a fake Docker Engine on a unix socket, for what real Docker cannot be made to do on cue: an image
// with a VOLUME, an attach that closes before its upgrade or never answers, and more runs at once than MAX_RUNS.
import { afterEach, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./docker.ts";
import { MAX_RUNS, runnerServer } from "./server.ts";

const IMAGE = `sha256:${"a".repeat(64)}`;
const http = (status: number, body = "") =>
  `HTTP/1.1 ${status} X\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
const UPGRADED = "HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n";

const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach((stop) => stop()));

/** Answers each request with `reply`'s raw response; null closes the connection, "" leaves it open and silent. */
const fakeEngine = (reply: (method: string, path: string) => string | null) => {
  const socket = join(tmpdir(), `engine-${crypto.randomUUID()}.sock`);
  const seen: string[] = [];
  const listener = Bun.listen<{ buffer: string }>({
    unix: socket,
    socket: {
      open(s) {
        s.data = { buffer: "" };
      },
      data(s, chunk) {
        s.data.buffer += chunk.toString();
        const end = s.data.buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const length = Number(/content-length: *(\d+)/i.exec(s.data.buffer.slice(0, end))?.[1] ?? 0);
        if (s.data.buffer.length < end + 4 + length) return;
        const [method = "", path = ""] = s.data.buffer.split(" ");
        s.data.buffer = s.data.buffer.slice(end + 4 + length);
        seen.push(`${method} ${path}`);
        const answer = reply(method, path);
        if (answer === null) s.end();
        else if (answer !== "") s.write(answer);
      },
    },
  });
  stops.push(() => listener.stop(true));
  return { docker: { socket }, seen };
};

const engine = (image: object, attach: string | null, created: string | null = http(201, '{"Id":"c1"}')) =>
  fakeEngine((_method, path) => {
    if (path.startsWith("/images/")) return http(200, JSON.stringify(image));
    if (path.startsWith("/containers/create")) return created;
    if (path.includes("/attach")) return attach;
    if (path.endsWith("/start")) return http(204);
    return http(204);
  });

const request = {
  image: IMAGE,
  backend: "backend.js",
  input: null,
  timeoutMs: 2_000,
  onCall: () => Promise.resolve(null),
};

test("an image with a VOLUME is refused before any container is created", async () => {
  const { docker, seen } = engine({ Config: { Volumes: { "/data": {} } } }, UPGRADED);
  expect(await run(docker, request)).toEqual({ ok: false, error: "unavailable" });
  expect(seen.some((r) => r.includes("/containers/create"))).toBe(false);
});

test("an attach closed before its upgrade ends the run, and the container is removed with its volumes", async () => {
  const { docker, seen } = engine({ Config: {} }, null);
  expect(await run(docker, { ...request, timeoutMs: 30_000 })).toEqual({ ok: false, error: "unavailable" });
  expect(seen).toContain("DELETE /containers/c1?force=true&v=true");
});

test("an attach the engine never answers still ends at the deadline, and the container is removed", async () => {
  const { docker, seen } = engine({ Config: {} }, "");
  expect(await run(docker, { ...request, timeoutMs: 200 })).toEqual({ ok: false, error: "timeout" });
  expect(seen).toContain("DELETE /containers/c1?force=true&v=true");
});

test("a cancel while the engine is still creating the container ends the run", async () => {
  const { docker, seen } = engine({ Config: {} }, UPGRADED, "");
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 100);
  expect(await run(docker, { ...request, timeoutMs: 30_000, signal: abort.signal })).toEqual({
    ok: false,
    error: "cancelled",
  });
  expect(seen.some((r) => r.startsWith("DELETE /containers/unset-plugin-"))).toBe(true);
});

test(`a run past MAX_RUNS (${MAX_RUNS}) at once answers unavailable at once`, async () => {
  const { docker } = engine({ Config: {} }, UPGRADED);
  const server = Bun.serve({ port: 0, ...runnerServer(docker) });
  stops.push(() => void server.stop(true));
  const outcomes = Array.from(
    { length: MAX_RUNS + 1 },
    () =>
      new Promise<unknown>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/run`);
        ws.onopen = () =>
          ws.send(JSON.stringify({ type: "run", image: IMAGE, backend: "backend.js", timeoutMs: 1_000 }));
        ws.onmessage = (event) => resolve((JSON.parse(String(event.data)) as { outcome: unknown }).outcome);
      }),
  );
  const settled = await Promise.all(outcomes);
  expect(settled.filter((o) => (o as { error?: string }).error === "unavailable")).toHaveLength(1);
  expect(settled.filter((o) => (o as { error?: string }).error === "timeout")).toHaveLength(MAX_RUNS);
});
