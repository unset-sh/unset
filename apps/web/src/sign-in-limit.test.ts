// Sign-in limits as staging runs them: TRUSTED_PROXY_MODE=socket, so every request comes from one peer and the only
// per-client key is the `__Host-login_attempt` cookie web mints (hooks.server.ts). The built server, as gate.test.ts.
// Backend is not running: a request that passes the gate reaches the route and fails there, which is not what is tested.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

const WEB = join(import.meta.dirname, "..");
const HOST = "unset.test";
const ORIGIN = `https://${HOST}`;

type Answer = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

let port = 0;

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const found = (server.address() as { port: number }).port;
      server.close(() => done(found));
    });
  });
}

/** One request; a `form` makes it a POST from our own origin, as a browser's form would. */
function call(
  path: string,
  options: { form?: Record<string, string>; cookie?: string | undefined; port?: number } = {},
): Promise<Answer> {
  const body = options.form === undefined ? undefined : new URLSearchParams(options.form).toString();
  const headers: Record<string, string> = { host: HOST, accept: "text/html" };
  if (options.cookie !== undefined) headers.cookie = options.cookie;
  if (body !== undefined) {
    headers.origin = ORIGIN;
    headers["content-type"] = "application/x-www-form-urlencoded";
    headers["content-length"] = String(Buffer.byteLength(body));
  }
  return new Promise<Answer>((done, fail) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: options.port ?? port,
        path,
        method: body === undefined ? "GET" : "POST",
        headers,
        setHost: false,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () =>
          done({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: text,
          }),
        );
      },
    );
    req.once("error", fail);
    req.end(body);
  });
}

/** The `name=value` of the sign-in cookie a response set, or undefined. */
function attemptCookie(answer: Answer): string | undefined {
  const header = answer.headers["set-cookie"];
  const lines = header === undefined ? [] : Array.isArray(header) ? header : [header];
  return lines.find((line) => line.startsWith("__Host-login_attempt="))?.split(";")[0];
}

async function startWeb() {
  const listen = await freePort();
  let output = "";
  const child = spawn("bun", ["server.ts"], {
    cwd: WEB,
    env: {
      PATH: process.env.PATH ?? "",
      UNSET_ENV: "test",
      UNSET_SERVICE: "web",
      UNSET_COMMIT: "c".repeat(40),
      LISTEN_PORT: String(listen),
      PUBLIC_ORIGIN: ORIGIN,
      HTTP_ALLOWED_HOSTS: HOST,
      TRUSTED_PROXY_MODE: "socket",
      BACKEND_URL: "http://127.0.0.1:9",
    },
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
  }
  for (let tries = 0; ; tries += 1) {
    const ready = await call("/health", { port: listen }).then(
      (answer) => answer.status === 200,
      () => false,
    );
    if (ready) break;
    if (tries > 100 || child.exitCode !== null) throw new Error(`web did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { child, port: listen };
}

const started: ChildProcess[] = [];
beforeEach(async () => {
  if (!existsSync(join(WEB, "build", "handler.js"))) throw new Error("no build: run `bun run build` first");
  const web = await startWeb();
  started.push(web.child);
  port = web.port;
}, 30_000);

afterEach(() => {
  for (const child of started.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
});

describe("sign-in limits in socket mode", () => {
  test("the_sign_in_form_gives_a_first_visitor_a_key_and_only_then", async () => {
    const first = await call("/login");
    expect(first.status).toBe(200);
    const cookie = attemptCookie(first);
    expect(cookie).toMatch(/^__Host-login_attempt=[A-Za-z0-9_-]{43}\.[0-9]{10}\.[A-Za-z0-9_-]{43}$/);
    expect(first.headers["cache-control"]).toBe("private, no-store");
    expect(attemptCookie(await call("/login", { cookie }))).toBeUndefined();
    // A forged value is no key: the form hands out a real one.
    const forged = `__Host-login_attempt=${"a".repeat(43)}.1800000000.${"b".repeat(43)}`;
    const minted = attemptCookie(await call("/login", { cookie: forged }));
    expect(minted).toMatch(/^__Host-login_attempt=[A-Za-z0-9_-]{43}\.[0-9]{10}\.[A-Za-z0-9_-]{43}$/);
    expect(minted).not.toBe(forged);
    // Nothing else mints one.
    expect(attemptCookie(await call("/"))).toBeUndefined();
  });

  test("a_sign_in_step_without_a_key_is_refused_before_the_limiter", async () => {
    const posted = await call("/login", {
      form: { handle: "alice.example.com" },
    });
    expect(posted.status).toBe(403);
    expect(posted.body).toContain("Open the sign-in page again");
    expect(attemptCookie(posted)).toBeUndefined();
    expect((await call("/auth/callback?code=c&state=s")).status).toBe(403);
  });

  test("a_flood_of_keyless_posts_does_not_block_a_visitor_who_has_a_key", async () => {
    for (let i = 0; i < 60; i += 1) {
      expect((await call("/login", { form: { handle: "alice.example.com" } })).status).toBe(403);
    }
    const cookie = attemptCookie(await call("/login"));
    expect(cookie).toBeDefined();
    const posted = await call("/login", {
      form: { handle: "alice.example.com" },
      cookie,
    });
    // It passed the gate and reached the route; backend is not running, so the route answers in its own way.
    expect(posted.status).not.toBe(403);
    expect(posted.status).not.toBe(429);
  });

  test("handing_out_keys_has_a_limit_of_its_own", async () => {
    let answer: Answer | undefined;
    for (let i = 0; i < 400 && answer?.status !== 429; i += 1) answer = await call("/login");
    expect(answer?.status).toBe(429);
    expect(answer?.headers["retry-after"]).toBeDefined();
    expect(attemptCookie(answer as Answer)).toBeUndefined();
  });
});
