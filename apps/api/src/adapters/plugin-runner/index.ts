// The API's side of the plugin runner (apps/plugin-runner, its own process with the Docker socket): reads package
// files over HTTP and runs a call over one WebSocket, answering the plugin's operation calls with the broker. The
// broker is bound to one installation before the socket opens, so nothing on the socket says who the plugin acts for.
import type { OperationResult, PluginRunner, RunOutcome } from "../../domains/plugins/index.ts";
import type { Fetch } from "../egress/index.ts";

/** Core operations one run may call; past it the run ends as `protocol`. */
export const MAX_CALLS = 50;

/**
 * `fetch` is the egress guard's, held to the runner's one origin. The WebSocket goes to that same configured origin;
 * the guard has no WebSocket form.
 */
export function createPluginRunner(options: {
  readonly url: string;
  readonly timeoutMs: number;
  readonly fetch: Fetch;
}): PluginRunner {
  const base = options.url.replace(/\/$/, "");
  return {
    async file(image, path) {
      try {
        const query = new URLSearchParams({ image, path });
        const response = await options.fetch(`${base}/files?${query}`);
        return response.status === 200 ? await response.text() : null;
      } catch {
        return null;
      }
    },
    run(image, manifest, input, broker) {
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
        // The runner kills the container at timeoutMs; this covers a runner that stops answering.
        const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), options.timeoutMs + 5_000);
        ws.onopen = () =>
          ws.send(
            JSON.stringify({ type: "run", image, backend: manifest.backend, input, timeoutMs: options.timeoutMs }),
          );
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
