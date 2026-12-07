// The plugin runner process's HTTP side (main.ts): the WebSocket `/run` runs one call of a package's bundled module
// (`plugin`, `module`) in a workerd isolate (workerd.ts), relaying the plugin's operation calls to the API and the
// API's answers back. Each call carries the run's token (`token`), which Core issued and reads who the plugin acts for
// from; the token stays here and never reaches the isolate. It checks no caller: the API must be its only one, on a
// network shared with nobody else.
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import type { Call, WorkerdRunner } from "./workerd.ts";

const MAX_TIMEOUT_MS = 30_000;
/** A package's name: the SHA-256 of its index. */
const PLUGIN = /^[0-9a-f]{64}$/;
/** A run token: 32 bytes, base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** Runs at once, for every caller together; a run past it answers `unavailable`. */
export const MAX_RUNS = 8;

type Socket = Bun.ServerWebSocket<{ answers: Map<number, (result: unknown) => void>; abort: AbortController }>;

export function runnerServer(isolates: WorkerdRunner) {
  let running = 0;
  return {
    fetch(request: Request, server: Bun.Server<Socket["data"]>) {
      const url = new URL(request.url);
      if (url.pathname === "/health") return new Response("ok");
      if (
        url.pathname === "/run" &&
        server.upgrade(request, { data: { answers: new Map(), abort: new AbortController() } })
      )
        return undefined;
      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: 2 << 20,
      message(ws: Socket, raw: string | Buffer) {
        let message: {
          type?: unknown;
          id?: unknown;
          result?: unknown;
          plugin?: unknown;
          module?: unknown;
          token?: unknown;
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
        const { plugin, module, token } = message;
        if (
          message.type !== "run" ||
          typeof plugin !== "string" ||
          !PLUGIN.test(plugin) ||
          typeof module !== "string" ||
          typeof token !== "string" ||
          !TOKEN.test(token)
        )
          return ws.close(1003);
        const timeoutMs = typeof message.timeoutMs === "number" ? Math.min(message.timeoutMs, MAX_TIMEOUT_MS) : 10_000;
        if (running >= MAX_RUNS) {
          ws.send(JSON.stringify({ type: "outcome", outcome: { ok: false, error: "unavailable" } }));
          return ws.close();
        }
        running += 1;
        const ran: Promise<RunOutcome> = isolates.run({
          plugin,
          backend: module,
          input: message.input,
          timeoutMs,
          signal: ws.data.abort.signal,
          onCall: (call: Call) =>
            new Promise<unknown>((resolve) => {
              ws.data.answers.set(call.id, resolve);
              ws.send(JSON.stringify({ type: "call", token, ...call }));
            }),
        });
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
