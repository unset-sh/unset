import { describe, expect, test } from "bun:test";
import { createLogger } from "../shared/log/index.ts";
import { apiListen, createServer } from "./serve.ts";
import { testDeps } from "./test-deps.ts";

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
    const app = createServer(testDeps({ ready: async () => false }), log);
    const response = await app.handle(new Request("http://backend/health"));
    await settle();
    expect(response.status).toBe(503);
    expect(records()).toEqual([
      expect.objectContaining({ event: "http.request", route: "/health", method: "GET", status: 503 }),
    ]);
  });

  test("an unmatched path is logged without the path", async () => {
    const { log, records } = capture();
    const app = createServer(testDeps({ ready: async () => true }), log);
    await app.handle(new Request("http://backend/did:plc:abcdefghijklmnopqrstuvwx/alice.example.com"));
    await settle();
    const text = JSON.stringify(records());
    expect(text).not.toContain("did:plc");
    expect(text).not.toContain("alice.example.com");
    expect(records()[0]).toMatchObject({ event: "http.request", route: "/*", status: 404 });
  });
});

describe("api listen", () => {
  test("plain http binds loopback only", () => {
    expect(apiListen(8080)).toEqual({ hostname: "127.0.0.1", port: 8080 });
  });

  test("mutual tls names every interface and asks for a client certificate", () => {
    const tls = { cert: "cert", key: "key", clientCa: "ca" };
    expect(apiListen(8443, tls)).toEqual({
      hostname: "0.0.0.0",
      port: 8443,
      tls: { cert: "cert", key: "key", ca: "ca", requestCert: true, rejectUnauthorized: true },
    });
  });
});

test("termination drains housekeeping once and releases the server", async () => {
  const code = `
    import { serve } from ${JSON.stringify(new URL("./serve.ts", import.meta.url).href)};
    import { testDeps } from ${JSON.stringify(new URL("./test-deps.ts", import.meta.url).href)};
    import { createLogger } from ${JSON.stringify(new URL("../shared/log/index.ts", import.meta.url).href)};
    const log = createLogger({service:"test",commit:"a".repeat(40),env:"test",write:()=>{}});
    serve(testDeps(), log, {api:0,probe:0}, undefined, async () => {
      console.log("cleanup-start");
      await Bun.sleep(20);
      console.log("cleanup-done");
    });
    process.emit("SIGTERM");
    process.emit("SIGINT");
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
