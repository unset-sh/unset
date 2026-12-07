// The plugin runner process's HTTP side (main.ts): `GET /files` reads a package file from a plugin image, and the
// WebSocket `/run` runs one call, relaying the plugin's operation calls to the API and the API's answers back. It
// checks no caller: the API must be its only one, on a network shared with nobody else.
// shortcut: no deployment gives it that network yet, give it one (or mTLS) before the runner is deployed.
//
// A call runs in its own container (docker.ts), or, given `isolates`, in a workerd isolate (workerd.ts) whose backend
// module is read from the same image, once per image and path.
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { type Call, type DockerSettings, readFile, run } from "./docker.ts";
import type { WorkerdRunner } from "./workerd.ts";

const PATH = /^[a-z0-9-]+(\/[a-z0-9-]+)*\.(js|html|json)$/;
const MAX_TIMEOUT_MS = 30_000;
/** Plugin containers running at once, for every caller together; a run past it answers `unavailable`. */
export const MAX_RUNS = 8;

type Socket = Bun.ServerWebSocket<{ answers: Map<number, (result: unknown) => void>; abort: AbortController }>;

export function runnerServer(docker: DockerSettings, isolates?: WorkerdRunner) {
  let running = 0;
  // An image is named by digest, so a module read from it never changes; a failed read is not kept.
  const modules = new Map<string, Promise<string | null>>();
  const moduleOf = (image: string, path: string) => {
    const key = `${image}\n${path}`;
    let found = modules.get(key);
    if (found === undefined) {
      found = readFile(docker, image, path);
      modules.set(key, found);
      void found.then((text) => text === null && modules.delete(key));
    }
    return found;
  };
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
        const { image, backend } = message;
        const call = {
          input: message.input,
          timeoutMs,
          signal: ws.data.abort.signal,
          onCall: (call: Call) =>
            new Promise<unknown>((resolve) => {
              ws.data.answers.set(call.id, resolve);
              ws.send(JSON.stringify({ type: "call", ...call }));
            }),
        };
        const ran: Promise<RunOutcome> =
          isolates === undefined
            ? run(docker, { image, backend, ...call })
            : moduleOf(image, backend).then((module) =>
                module === null
                  ? { ok: false, error: "unavailable" }
                  : isolates.run({ plugin: image, backend: module, ...call }),
              );
        void ran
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
