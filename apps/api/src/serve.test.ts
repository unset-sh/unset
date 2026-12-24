import { describe, expect, test } from "bun:test";
import { createLogger } from "./shared/log/index.ts";
import { timedStep } from "./shared/log/steps.ts";
import { askedBy, askerOf, type Did } from "./shared/identity/index.ts";
import { createPreferences } from "./modules/preferences/preferences.ts";
import { MAX_PREFERENCES_BODY_BYTES } from "./modules/preferences/model.ts";
import { MAX_UPLOAD_BYTES } from "./modules/image/model.ts";
import { MAX_REQUEST_BODY_BYTES } from "@unset-sh/server-kit";
import { API_IDLE_TIMEOUT_S, apiListen, createServer, LARGE_BODIES_HELD } from "./serve.ts";
import { PLUGIN_RUN_TIMEOUT_MS, RUN_GRACE_MS } from "./modules/plugins/broker.ts";
import { readiness, testClients } from "./libs/testing/index.ts";
import { testDeps, WEB_ORIGIN } from "./app-tests/test-deps/index.ts";

function capture() {
  const lines: string[] = [];
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: (l) => lines.push(l) });
  const records = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { log, records };
}

/** onAfterResponse runs after the response is handed back, so wait a turn for its line. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("request log", () => {
  test("one line per response, with the route template", async () => {
    const { log, records } = capture();
    const app = createServer(testDeps({ probes: testClients(readiness(async () => false)) }), log);
    const response = await app.handle(new Request("http://backend/health"));
    await settle();
    expect(response.status).toBe(503);
    expect(records()).toEqual([
      expect.objectContaining({ event: "http.request", route: "/health", method: "GET", status: 503 }) as Record<
        string,
        unknown
      >,
    ]);
  });

  test("the line adds up the request's outside calls", async () => {
    const { log, records } = capture();
    const ready = () => timedStep("pds", async () => true);
    const app = createServer(testDeps({ probes: testClients(readiness(ready)) }), log);
    await app.handle(new Request("http://backend/health"));
    await app.handle(new Request("http://backend/health"));
    await settle();
    expect(records().map((line) => line.steps)).toEqual([
      expect.stringMatching(/^pds=\d+,pds-n=1$/),
      expect.stringMatching(/^pds=\d+,pds-n=1$/),
    ]);
  });

  test("an unmatched path is logged without the path", async () => {
    const { log, records } = capture();
    const app = createServer(testDeps({ probes: testClients(readiness(async () => true)) }), log);
    await app.handle(new Request("http://backend/did:plc:abcdefghijklmnopqrstuvwx/alice.example.com"));
    await settle();
    const text = JSON.stringify(records());
    expect(text).not.toContain("did:plc");
    expect(text).not.toContain("alice.example.com");
    expect(records()[0]).toMatchObject({ event: "http.request", route: "/*", status: 404 });
  });

  test("carries web's request id when it sends a well-formed one", async () => {
    const { log, records } = capture();
    const app = createServer(testDeps({ probes: testClients(readiness(async () => true)) }), log);
    const reqId = "0f8e2b9c-4d1a-4e6f-9a3b-7c5d1e2f3a4b";
    await app.handle(new Request("http://backend/health", { headers: { "x-request-id": reqId } }));
    await settle();
    expect(records()[0]).toMatchObject({ event: "http.request", reqId });
  });

  test("gives a request without a usable id one of its own", async () => {
    const { log, records } = capture();
    const app = createServer(testDeps({ probes: testClients(readiness(async () => true)) }), log);
    await app.handle(new Request("http://backend/health", { headers: { "x-request-id": "did:plc:abc" } }));
    await settle();
    const [line] = records();
    expect(line?.reqId).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(records())).not.toContain("did:plc");
  });
});

describe("api listen", () => {
  test("plain http binds loopback only", () => {
    expect(apiListen(8080)).toEqual({
      hostname: "127.0.0.1",
      port: 8080,
      // The socket admits a picture upload; the gate holds every other route to MAX_REQUEST_BODY_BYTES (below).
      maxRequestBodySize: MAX_UPLOAD_BYTES,
      idleTimeout: API_IDLE_TIMEOUT_S,
    });
  });

  test("mutual tls names every interface and asks for a client certificate", () => {
    const tls = { cert: "cert", key: "key", clientCa: "ca" };
    expect(apiListen(8443, tls)).toEqual({
      hostname: "0.0.0.0",
      port: 8443,
      maxRequestBodySize: MAX_UPLOAD_BYTES,
      idleTimeout: API_IDLE_TIMEOUT_S,
      tls: { cert: "cert", key: "key", ca: "ca", requestCert: true, rejectUnauthorized: true },
    });
  });
});

test("a connection outlasts the slowest plugin run, with room to spare", () => {
  expect(API_IDLE_TIMEOUT_S * 1000).toBeGreaterThanOrEqual(2 * (PLUGIN_RUN_TIMEOUT_MS + RUN_GRACE_MS));
});

test("larger body routes each have their own cap; other routes retain 32 KiB", async () => {
  const { log } = capture();
  const app = createServer(testDeps({ sessions: { current: () => Promise.resolve(null) } }), log);
  const declared = (path: string, method: string, bytes: number) =>
    app.handle(
      new Request(`http://backend${path}`, {
        method,
        headers: { "content-type": "application/octet-stream", "content-length": String(bytes) },
        body: new Uint8Array(1),
      }),
    );
  // An upload of the largest size passes the gate (and is then refused for want of a session).
  expect((await declared("/me/images", "POST", MAX_UPLOAD_BYTES)).status).toBe(401);
  expect((await declared("/me/images", "POST", MAX_UPLOAD_BYTES + 1)).status).toBe(413);
  // The same size anywhere else, or another method on the upload path, is held to 32 KiB.
  expect((await declared("/me/page/documents", "PATCH", MAX_REQUEST_BODY_BYTES + 1)).status).toBe(413);
  expect((await declared("/me/images", "PUT", MAX_REQUEST_BODY_BYTES + 1)).status).toBe(413);
  // The chat door's key copy: a 5 MiB file in base64url and its envelope pass; any other door route stays at 32 KiB.
  expect((await declared("/chat-door/space-copies", "POST", 6_990_000)).status).not.toBe(413);
  expect((await declared("/chat-door/space-copies", "POST", 7_000_000)).status).toBe(413);
  expect((await declared("/chat-door/space-copies/read", "POST", MAX_REQUEST_BODY_BYTES + 1)).status).toBe(413);
  await settle();
});

/** A body that declares `bytes`, of which only the first arrive until `finish`. */
function slowBody(path: string, method: string, bytes: number) {
  const { promise, resolve: finish } = Promise.withResolvers<void>();
  const seen = { read: false };
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        seen.read = true;
        controller.enqueue(new TextEncoder().encode("{"));
        await promise;
        controller.enqueue(new TextEncoder().encode("}"));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const headers = { "content-type": "application/json", "content-length": String(bytes) };
  return { request: new Request(`http://backend${path}`, { method, headers, body }), seen, finish };
}

test.each([
  ["/chat-door/space-copies", "POST"],
  ["/me/preferences", "PATCH"],
])("only so many large bodies to %s are held at once, and the next waits its turn", async (path, method) => {
  const { log } = capture();
  const app = createServer(testDeps({ sessions: { current: () => Promise.resolve(null) } }), log, { waitMs: 100 });
  const LARGE = MAX_REQUEST_BODY_BYTES + 1;
  const slow = Array.from({ length: LARGE_BODIES_HELD }, () => slowBody(path, method, LARGE));
  const answers = slow.map(({ request }) => app.handle(request));
  await Bun.sleep(20);
  expect(slow.every(({ seen }) => seen.read)).toBe(true);

  const refused = slowBody(path, method, LARGE);
  const answer = await app.handle(refused.request);
  expect(answer.status).toBe(503);
  expect(await answer.json()).toMatchObject({ status: 503, code: "busy" });
  expect(refused.seen.read).toBe(false);
  // A body that declares no length may be as large. An ordinary one, and another route's, waits for nobody.
  const undeclared = new Request(`http://backend${path}`, { method, body: slowBody(path, method, 2).request.body });
  expect((await app.handle(undeclared)).status).toBe(503);
  const small = slowBody(path, method, 2);
  small.finish();
  expect((await app.handle(small.request)).status).not.toBe(503);

  const next = slowBody(path, method, LARGE);
  next.finish();
  const waiting = app.handle(next.request);
  slow[0]?.finish();
  expect((await waiting).status).not.toBe(503);
  for (const { finish } of slow) finish();
  for (const each of answers) expect((await each).status).not.toBe(503);
  // Every place was given back, however its request ended.
  const again = Array.from({ length: LARGE_BODIES_HELD }, () => slowBody(path, method, LARGE));
  for (const { finish } of again) finish();
  for (const each of again.map(({ request }) => app.handle(request))) expect((await each).status).not.toBe(503);
});

test("a large body that does not arrive gives its place back", async () => {
  const { log } = capture();
  const app = createServer(testDeps(), log, { waitMs: 1_000, bodyMs: 50 });
  const slow = () => app.handle(slowBody("/chat-door/space-copies", "POST", 6_990_000).request);
  const answers = await Promise.all(Array.from({ length: 2 * LARGE_BODIES_HELD }, slow));
  expect(answers.map(({ status }) => status)).toEqual(answers.map(() => 400));
});

test("an oversized body is a problem document", async () => {
  const { log, records } = capture();
  const app = createServer(testDeps(), log);
  const body = "x".repeat(MAX_REQUEST_BODY_BYTES + 1);
  const response = await app.handle(
    new Request("http://backend/health", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
  );
  await settle();
  expect(response.status).toBe(413);
  expect(response.headers.get("content-type")).toBe("application/problem+json");
  expect(await response.json()).toEqual({
    type: "about:blank",
    title: "Content Too Large",
    status: 413,
    code: "payload_too_large",
  });
  expect(JSON.stringify(records())).not.toContain("x".repeat(32));
});

test("termination drains housekeeping and exits 0", async () => {
  const code = `
    import { createServer, serve } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    import { testDeps, WEB_ORIGIN } from ${JSON.stringify(new URL("./app-tests/test-deps/index.ts", import.meta.url).href)};
    import { createLogger } from ${JSON.stringify(new URL("./shared/log/index.ts", import.meta.url).href)};
    const log = createLogger({service:"test",commit:"a".repeat(40),env:"test",write:()=>{}});
    const deps = testDeps();
    serve(createServer(deps, log), async () => true, log, {api:0,probe:0}, undefined, async () => {
      console.log("cleanup-start");
      await Bun.sleep(20);
      console.log("cleanup-done");
    });
    process.emit("SIGTERM");
  `;
  const child = Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
  const timeout = setTimeout(() => child.kill(), 2_000);
  try {
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stdout).text()).toBe("cleanup-start\ncleanup-done\n");
    expect(await new Response(child.stderr).text()).toBe("");
  } finally {
    clearTimeout(timeout);
    child.kill();
  }
});

test("what runs once drained waits for the requests in flight", async () => {
  const code = `
    import { Elysia } from "elysia";
    import { serve } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    import { createLogger } from ${JSON.stringify(new URL("./shared/log/index.ts", import.meta.url).href)};
    const log = createLogger({service:"test",commit:"a".repeat(40),env:"test",write:()=>{}});
    const app = new Elysia().get("/", async () => {
      process.emit("SIGTERM");
      await Bun.sleep(50);
      console.log("answered");
      return "ok";
    });
    serve(app, async () => true, log, {api:0,probe:0}, undefined, undefined, async () => console.log("drained"));
    fetch("http://127.0.0.1:" + app.server.port).catch(() => {});
  `;
  const child = Bun.spawn([process.execPath, "-e", code], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  const timeout = setTimeout(() => child.kill(), 2_000);
  try {
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stdout).text()).toBe("answered\ndrained\n");
  } finally {
    clearTimeout(timeout);
    child.kill();
  }
});

test("the server gate accepts a full source preference payload with escaped Unicode", async () => {
  const { log } = capture();
  let saved: unknown;
  const preferences = createPreferences(
    {
      load: async () => ({ ok: true, value: null, cid: null }),
      saveOver: async (_did, value) => {
        saved = value;
        return { ok: true };
      },
    },
    (_did, work) => work(),
    () => "2026-12-05T00:00:00Z",
  );
  const app = createServer(
    testDeps({
      sessions: { current: async () => ({ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did, expiresAt: new Date() }) },
      authorizer: { may: async () => "allow" },
      preferences,
    }),
    log,
  );
  // 100 UTF-8 bytes each, the lexicon's limit.
  const names = Array.from({ length: 1000 }, (_, i) => "界".repeat(32) + String(i).padStart(4, "0"));
  const patch = { searchEnabledEngines: names.slice(0, 500), searchDisabledEngines: names.slice(500) };
  // Escapes are valid JSON too; the byte gate must not mistake a valid full catalogue for an oversized body.
  const body = JSON.stringify(patch).replaceAll("界", "\\u754c");
  expect(new TextEncoder().encode(body).length).toBeGreaterThan(MAX_REQUEST_BODY_BYTES);
  // Twice, since the edit may say what the page showed for both lists too.
  expect(2 * new TextEncoder().encode(body).length).toBeLessThan(MAX_PREFERENCES_BODY_BYTES);
  const response = await app.handle(
    new Request("http://backend/me/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: WEB_ORIGIN, cookie: "s=1" },
      body,
    }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject(patch);
  const { searchEnabledEngines: enabledEngines, searchDisabledEngines: disabledEngines } = patch;
  expect(saved).toMatchObject({ search: { enabledEngines, disabledEngines } });
});

test("preferences byte exception is bounded and applies only to PATCH", async () => {
  const { log } = capture();
  const app = createServer(testDeps({ sessions: { current: async () => null } }), log);
  const request = (method: string, bytes: number) =>
    app.handle(
      new Request("http://backend/me/preferences", {
        method,
        headers: { "content-type": "application/json" },
        body: "{}" + " ".repeat(bytes - 2),
      }),
    );
  expect((await request("PATCH", MAX_PREFERENCES_BODY_BYTES)).status).toBe(401);
  expect((await request("PATCH", MAX_PREFERENCES_BODY_BYTES + 1)).status).toBe(413);
  expect((await request("POST", MAX_REQUEST_BODY_BYTES + 1)).status).toBe(413);
  expect((await request("PUT", MAX_REQUEST_BODY_BYTES + 1)).status).toBe(413);
});

test("each request has its own asker, from the read of its session to its end", async () => {
  const { log } = capture();
  const [first, second] = [`did:plc:${"a".repeat(24)}` as Did, `did:plc:${"b".repeat(24)}` as Did];
  const seen: unknown[] = [];
  const bothRead = Promise.withResolvers<void>();
  let reading = 2;
  const app = createServer(
    testDeps({
      sessions: {
        current: async (headers) => {
          const did = headers.get("authorization") as Did;
          askedBy({ did, userId: `user of ${did}` });
          if (--reading === 0) bothRead.resolve();
          await bothRead.promise;
          return { did, expiresAt: new Date() };
        },
        email: async () => ({ status: "confirmed", asked: null }),
        legal: async (headers) => {
          seen.push([headers.get("authorization"), askerOf(first)?.userId, askerOf(second)?.userId]);
          return null;
        },
      },
    }),
    log,
  );
  await Promise.all(
    [first, second].map((did) =>
      app.handle(new Request("http://backend/me/session", { headers: { authorization: did } })),
    ),
  );
  expect(seen.toSorted()).toEqual([
    [first, `user of ${first}`, undefined],
    [second, undefined, `user of ${second}`],
  ]);
  expect(askerOf(first)).toBeUndefined();
  await settle();
});
