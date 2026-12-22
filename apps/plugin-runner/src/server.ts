// The runner's HTTP side: the WebSocket `/run` runs one call of a package's module in a workerd isolate and answers its
// outcome. The run's token stays here and never reaches the isolate. It checks no caller: the API is its only one.
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { isRequestId } from "@unset-sh/server-kit";
import type { CoreCall } from "./core.ts";
import type { WorkerdRunner } from "./workerd.ts";

const MAX_TIMEOUT_MS = 30_000;
/** A package's name: the SHA-256 of its index. */
const PLUGIN = /^[0-9a-f]{64}$/;
/** A run token: 32 bytes, base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** Runs at once across every plugin, each a workerd process; a run past it answers `unavailable`. */
export const MAX_RUNS = 4;
/** Runs at once of one plugin, so no plugin takes every slot; a run past it answers `unavailable`. */
export const MAX_PER_PLUGIN = 2;

type Socket = Bun.ServerWebSocket<{ abort: AbortController }>;

/** One line per run: how it ended, how long it took and the request id the API gave it. */
export type Report = (fields: { readonly reason: string; readonly ms: number; readonly reqId?: string }) => void;

export function runnerServer(isolates: WorkerdRunner, core: CoreCall, report: Report = () => undefined) {
  let running = 0;
  const perPlugin = new Map<string, number>();
  return {
    fetch(request: Request, server: Bun.Server<Socket["data"]>) {
      const url = new URL(request.url);
      if (url.pathname === "/health") return new Response("ok");
      if (url.pathname === "/run" && server.upgrade(request, { data: { abort: new AbortController() } }))
        return undefined;
      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: 2 << 20,
      message(ws: Socket, raw: string | Buffer) {
        let message: {
          type?: unknown;
          plugin?: unknown;
          module?: unknown;
          token?: unknown;
          input?: unknown;
          timeoutMs?: unknown;
          reqId?: unknown;
        };
        try {
          message = JSON.parse(String(raw)) as typeof message;
        } catch {
          return ws.close(1003);
        }
        const { plugin, module, token } = message;
        const reqId = isRequestId(message.reqId) ? message.reqId : undefined;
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
        const started = performance.now();
        const ended = (reason: string) =>
          report({ reason, ms: Math.round(performance.now() - started), ...(reqId === undefined ? {} : { reqId }) });
        const ofPlugin = perPlugin.get(plugin) ?? 0;
        if (running >= MAX_RUNS || ofPlugin >= MAX_PER_PLUGIN) {
          ws.send(JSON.stringify({ type: "outcome", outcome: { ok: false, error: "unavailable" } }));
          ended("unavailable");
          return ws.close();
        }
        running += 1;
        perPlugin.set(plugin, ofPlugin + 1);
        const ran: Promise<RunOutcome> = isolates.run({
          plugin,
          backend: module,
          input: message.input,
          timeoutMs,
          signal: ws.data.abort.signal,
          onCall: (call) => core(token, call, ws.data.abort.signal, reqId),
        });
        void ran
          .then((outcome) => {
            ended(outcome.ok ? "ok" : outcome.error);
            ws.send(JSON.stringify({ type: "outcome", outcome }));
            ws.close();
          })
          .catch(() => {
            ended("failed");
            ws.close();
          })
          .finally(() => {
            running -= 1;
            const left = (perPlugin.get(plugin) ?? 1) - 1;
            if (left === 0) perPlugin.delete(plugin);
            else perPlugin.set(plugin, left);
          });
      },
      close(ws: Socket) {
        ws.data.abort.abort();
      },
    },
  };
}
