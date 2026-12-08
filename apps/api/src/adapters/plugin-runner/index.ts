// The API's side of the plugin runner (apps/plugin-runner, its own process): starts a run over one WebSocket, sending
// the plugin's bundled backend module and its run token, and waits for the outcome. The plugin's calls to Core do not
// come back over this socket: the runner makes them over HTTPS with the token (server/plugin-calls.ts).
import { currentRequestId } from "@unset-sh/server-kit";
import { type PluginRunner, RUN_GRACE_MS, type RunOutcome } from "../../domains/plugins/index.ts";

/** The WebSocket goes to the one configured origin; the egress guard has no WebSocket form. */
export function createPluginRunner(options: { readonly url: string; readonly timeoutMs: number }): PluginRunner {
  const base = options.url.replace(/\/$/, "");
  return {
    timeoutMs: options.timeoutMs,
    run(plugin, module, input, token) {
      return new Promise<RunOutcome>((resolve) => {
        const reqId = currentRequestId();
        const ws = new WebSocket(`${base.replace(/^http/, "ws")}/run`);
        let done = false;
        const finish = (outcome: RunOutcome) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          ws.close();
          resolve(outcome);
        };
        // The runner stops the run at timeoutMs; this covers a runner that stops answering.
        const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), options.timeoutMs + RUN_GRACE_MS);
        ws.onopen = () =>
          ws.send(JSON.stringify({ type: "run", plugin, module, token, input, timeoutMs: options.timeoutMs, reqId }));
        ws.onmessage = (event) => {
          let message: { type?: unknown; outcome?: RunOutcome };
          try {
            message = JSON.parse(String(event.data)) as typeof message;
          } catch {
            return finish({ ok: false, error: "protocol" });
          }
          if (message.type === "outcome" && message.outcome !== undefined) return finish(message.outcome);
          finish({ ok: false, error: "protocol" });
        };
        ws.onerror = () => finish({ ok: false, error: "unavailable" });
        ws.onclose = () => finish({ ok: false, error: "unavailable" });
      });
    },
  };
}
