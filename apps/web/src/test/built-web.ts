// For tests of the built server: `bun server.ts` as a process of its own, a stand-in for the API whose answers each test
// chooses, and one HTTP call that keeps the answer's exact bytes. With no build it fails, it never skips.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export const WEB = join(import.meta.dirname, "..", "..");
export const HOST = "unset.test";
export const ORIGIN = `https://${HOST}`;

/** One call the stand-in API got: its exact body, and when its caller hung up before the answer was complete. */
export type ApiCall = {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly headers: IncomingHttpHeaders;
  readonly token: string | undefined;
  readonly body: Buffer;
  readonly hungUp: Promise<void>;
};
export type ApiAnswer = {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string | Buffer | AsyncIterable<Buffer>;
};
export type Api = (call: ApiCall) => ApiAnswer | Promise<ApiAnswer>;

export const json = (body: unknown, status = 200): ApiAnswer => ({
  status,
  headers: { "content-type": status < 400 ? "application/json" : "application/problem+json" },
  body: JSON.stringify(body),
});
export const problem = (status: number, code: string): ApiAnswer =>
  json({ type: "about:blank", title: "x", status, code }, status);

/** An API on a free loopback port that answers with `api`. */
export async function startApi(api: Api) {
  const server = createServer((req, res) => {
    const hungUp = new Promise<void>((done) => res.once("close", () => !res.writableEnded && done()));
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
      const { pathname, search } = new URL(req.url ?? "/", "http://api");
      const { headers, method = "GET" } = req;
      const token = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1];
      const path = decodeURIComponent(pathname);
      const out = await api({ method, path, search, headers, token, body: Buffer.concat(chunks), hungUp });
      res.writeHead(out.status ?? 200, out.headers);
      if (typeof out.body === "string" || Buffer.isBuffer(out.body) || out.body === undefined) res.end(out.body);
      else {
        for await (const part of out.body) res.write(part);
        res.end();
      }
    })().catch(() => res.destroy());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export type Answer = { status: number; headers: IncomingHttpHeaders; bytes: Buffer; body: string };
export type CallOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** Hangs up when it aborts; the call then rejects. */
  signal?: AbortSignal;
  /** Called as each part of the answer arrives. */
  onChunk?: () => void;
};

let address = 0;
/** A client address no other call used lately, so no test spends another's limit. */
const clientAddress = () => `203.0.113.${(address++ % 250) + 1}`;

export function callWeb(port: number, path: string, options: CallOptions = {}): Promise<Answer> {
  const headers = { host: HOST, "x-forwarded-for": clientAddress(), accept: "text/html", ...options.headers };
  return new Promise((done, fail) => {
    const { method = "GET", signal } = options;
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method, headers, setHost: false, agent: false, ...(signal ? { signal } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          options.onChunk?.();
        });
        res.once("error", fail);
        res.once("end", () => {
          const bytes = Buffer.concat(chunks);
          done({ status: res.statusCode ?? 0, headers: res.headers, bytes, body: bytes.toString("utf8") });
        });
      },
    );
    req.once("error", fail);
    req.end(options.body);
  });
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** Web's process with `settings` over the ones a test run needs, from the folder `cwd`. Not waited for. */
export async function spawnWeb(settings: Record<string, string | undefined> = {}, cwd = WEB) {
  if (!existsSync(join(cwd, "build", "handler.js"))) throw new Error("no build: run `bun run build` first");
  const port = await freePort();
  const child = spawn("bun", ["server.ts"], {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      UNSET_ENV: "test",
      UNSET_SERVICE: "web",
      UNSET_COMMIT: "c".repeat(40),
      LISTEN_PORT: String(port),
      ORIGIN,
      HTTP_ALLOWED_HOSTS: HOST,
      TRUSTED_PROXY_MODE: "header",
      TRUSTED_PROXY_HEADER: "x-forwarded-for",
      TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
      BACKEND_URL: "http://127.0.0.1:9",
      ...settings,
    },
  });
  const log = { text: "" };
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk: Buffer) => (log.text += chunk.toString("utf8")));
  // `close`, not `exit`: only then is all it wrote read (nodejs.org/api/child_process.html, event "close").
  const exited = new Promise<number | null>((done) => child.once("close", done));
  return {
    port,
    log,
    exited,
    call: (path: string, options?: CallOptions) => callWeb(port, path, options),
    terminate: () => child.kill("SIGTERM"),
    stop: async () => {
      child.kill("SIGKILL");
      await exited;
    },
  };
}

/** `spawnWeb`, once it answers its health probe. */
export async function startWeb(settings: Record<string, string | undefined> = {}, cwd = WEB) {
  const web = await spawnWeb(settings, cwd);
  let ended = false;
  void web.exited.then(() => (ended = true));
  for (let tries = 0; ; tries += 1) {
    const health = await web.call("/health").catch(() => undefined);
    if (health?.status === 200) return web;
    if (tries > 200 || ended) throw new Error(`web did not start:\n${web.log.text}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
