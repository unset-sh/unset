// The plugin runner process's HTTP side (main.ts): `GET /files` reads a package file from a plugin image, and the
// WebSocket `/run` runs one call, relaying the plugin's operation calls to the API and the API's answers back. It
// checks no caller: the API must be its only one, on a network shared with nobody else.
// shortcut: no deployment gives it that network yet, give it one (or mTLS) before the runner is deployed.
import { type DockerSettings, readFile, run } from "./docker.ts";

const PATH = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html|json)$/;
const MAX_TIMEOUT_MS = 30_000;
/** Plugin containers running at once, for every caller together; a run past it answers `unavailable`. */
export const MAX_RUNS = 8;

type Socket = Bun.ServerWebSocket<{ answers: Map<number, (result: unknown) => void>; abort: AbortController }>;

export function runnerServer(docker: DockerSettings) {
  let running = 0;
  return {
    async fetch(request: Request, server: Bun.Server<Socket["data"]>) {
      const url = new URL(request.url);
      if (url.pathname === "/health") return new Response("ok");
      if (url.pathname === "/files" && request.method === "GET") {
        const image = url.searchParams.get("image") ?? "";
        const path = url.searchParams.get("path") ?? "";
        if (!PATH.test(path)) return new Response(null, { status: 400 });
        const text = await readFile(docker, image, path);
        return text === null ? new Response(null, { status: 404 }) : new Response(text);
      }
      if (
        url.pathname === "/run" &&
        server.upgrade(request, { data: { answers: new Map(), abort: new AbortController() } })
      )
        return undefined;
      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: 1 << 20,
      message(ws: Socket, raw: string | Buffer) {
        let message: {
          type?: unknown;
          id?: unknown;
          result?: unknown;
          image?: unknown;
          backend?: unknown;
          input?: unknown;
          timeoutMs?: unknown;
        };
        try {
          message = JSON.parse(String(raw)) as typeof message;
        } catch {
          return ws.close(1003);
        }
        if (message.type === "result" && typeof message.id === "number") {
          ws.data.answers.get(message.id)?.(message.result);
          ws.data.answers.delete(message.id);
          return;
        }
        if (message.type !== "run" || typeof message.image !== "string" || typeof message.backend !== "string")
          return ws.close(1003);
        if (!PATH.test(message.backend)) return ws.close(1003);
        const timeoutMs = typeof message.timeoutMs === "number" ? Math.min(message.timeoutMs, MAX_TIMEOUT_MS) : 10_000;
        if (running >= MAX_RUNS) {
          ws.send(JSON.stringify({ type: "outcome", outcome: { ok: false, error: "unavailable" } }));
          return ws.close();
        }
        running += 1;
        void run(docker, {
          image: message.image,
          backend: message.backend,
          input: message.input,
          timeoutMs,
          signal: ws.data.abort.signal,
          onCall: (call) =>
            new Promise((resolve) => {
              ws.data.answers.set(call.id, resolve);
              ws.send(JSON.stringify({ type: "call", ...call }));
            }),
        })
          .then((outcome) => {
            ws.send(JSON.stringify({ type: "outcome", outcome }));
            ws.close();
          })
          .finally(() => (running -= 1));
      },
      close(ws: Socket) {
        ws.data.abort.abort();
      },
    },
  };
}
