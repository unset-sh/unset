// The API's side of the plugin runner (apps/plugin-runner, its own process): runs a call over one WebSocket, sending the
// plugin's bundled backend module and answering its operation calls with the broker. The broker is bound to one
// installation before the socket opens, so nothing on the socket says who the plugin acts for.
import type { OperationResult, PluginRunner, RunOutcome } from "../../domains/plugins/index.ts";

/** Core operations one run may call; past it the run ends as `protocol`. */
export const MAX_CALLS = 50;

/** The WebSocket goes to the one configured origin; the egress guard has no WebSocket form. */
export function createPluginRunner(options: { readonly url: string; readonly timeoutMs: number }): PluginRunner {
  const base = options.url.replace(/\/$/, "");
  return {
    run(plugin, module, input, broker) {
      return new Promise<RunOutcome>((resolve) => {
        const ws = new WebSocket(`${base.replace(/^http/, "ws")}/run`);
        let done = false;
        let calls = 0;
        const finish = (outcome: RunOutcome) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          ws.close();
          resolve(outcome);
        };
        // The runner stops the run at timeoutMs; this covers a runner that stops answering.
        const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), options.timeoutMs + 5_000);
        ws.onopen = () => ws.send(JSON.stringify({ type: "run", plugin, module, input, timeoutMs: options.timeoutMs }));
        ws.onmessage = (event) => {
          const message = JSON.parse(String(event.data)) as {
            type?: string;
            id?: number;
            operation?: unknown;
            input?: unknown;
            outcome?: RunOutcome;
          };
          if (message.type === "outcome" && message.outcome !== undefined) return finish(message.outcome);
          if (message.type === "call" && typeof message.id === "number") {
            if (++calls > MAX_CALLS) return finish({ ok: false, error: "protocol" });
            const id = message.id;
            void broker(message.operation, message.input)
              .catch((): OperationResult => ({ ok: false, error: "unavailable" }))
              .then((result) => {
                if (!done) ws.send(JSON.stringify({ type: "result", id, result }));
              });
          }
        };
        ws.onerror = () => finish({ ok: false, error: "unavailable" });
        ws.onclose = () => finish({ ok: false, error: "unavailable" });
      });
    },
  };
}
