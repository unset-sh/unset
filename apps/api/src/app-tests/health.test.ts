import { expect, test } from "bun:test";
import { createServer } from "../serve.ts";
import { createReady } from "../shared/http/health/service.ts";
import { createLogger } from "../shared/log/index.ts";
import { testDeps } from "./test-deps/index.ts";

const log = createLogger({ service: "test", commit: "0".repeat(40), env: "test", write: () => {} });
const up = async () => true;
const down = async () => false;
const thrown = () => {
  throw new Error("down");
};
const stalled = () => new Promise<boolean>(() => undefined);
const all = { db: { ready: up }, authDatabase: { ready: up }, valkey: { ready: up } };

test.each([
  ["every client answers", up, 200, "ok"],
  ["one is down", down, 503, "unavailable"],
  ["one throws", thrown, 503, "unavailable"],
  ["one rejects", () => Promise.reject(new Error("down")), 503, "unavailable"],
  ["one is not heard in time", stalled, 503, "unavailable"],
])("GET /health when %s", async (_, ready, status, says) => {
  for (const client of ["db", "authDatabase", "valkey"] as const) {
    const app = createServer(testDeps({ ready: createReady({ ...all, [client]: { ready } }, 20) }), log);
    const response = await app.handle(new Request("http://backend/health"));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ status: says });
  }
});

test("a process that stops still answers the health questions it was asked, and takes no more", async () => {
  const free = () => {
    const taken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
    const { port } = taken;
    void taken.stop(true);
    return port;
  };
  const [api, probe] = [free(), free()];
  const at = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  const code = `
    import { createServer, serve } from ${at("../serve.ts")};
    import { testDeps } from ${at("./test-deps/index.ts")};
    import { createLogger } from ${at("../shared/log/index.ts")};
    const log = createLogger({ service: "test", commit: "a".repeat(40), env: "test", write: () => {} });
    const answer = Promise.withResolvers();
    process.on("message", () => answer.resolve(true));
    let asked = 0;
    const ready = () => (++asked === 2 && process.send("asked"), answer.promise);
    const stopping = async () => void setTimeout(() => process.send("stopping"), 20);
    serve(createServer(testDeps({ ready }), log), ready, log, { api: ${api}, probe: ${probe} }, undefined, stopping);
    process.send("listening");
  `;
  const heard = {
    listening: Promise.withResolvers(),
    asked: Promise.withResolvers(),
    stopping: Promise.withResolvers(),
  };
  const child = Bun.spawn([process.execPath, "-e", code], {
    ipc: (said: keyof typeof heard) => heard[said].resolve(undefined),
    timeout: 6_000,
  });
  const ask = () =>
    Promise.all(
      [api, probe].map((port) =>
        fetch(`http://127.0.0.1:${port}/health`, { keepalive: false }).then(
          ({ status }) => status,
          () => "refused",
        ),
      ),
    );
  await heard.listening.promise;
  const before = ask();
  await heard.asked.promise;
  child.kill("SIGTERM");
  await heard.stopping.promise;
  expect(await ask()).toEqual(["refused", "refused"]);
  child.send("answer");
  expect(await before).toEqual([200, 200]);
  expect(await child.exited).toBe(0);
});
