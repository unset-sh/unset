// Runs inside the plugin's container as /core/run.js: loads its backend and carries its calls to Core over stdin and
// stdout, one JSON object a line. The plugin can rewrite all of this; Core trusts none of it (apps/api
// adapters/plugin-runner/docker.ts).
/** @import { Backend, OperationResult } from "./index.ts" */
export {};

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- a dynamic import is typed by the cast
const plugin = /** @type {{ default: Backend }} */ (await import(process.argv[2] ?? "/plugin/backend.js"));
/** @type {Map<number, (result: OperationResult) => void>} */
const pending = new Map();
let next = 0;
/** @param {unknown} message */
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const core = {
  /** @param {string} operation @param {unknown} input @returns {Promise<OperationResult>} */
  call: (operation, input) =>
    new Promise((resolve) => {
      next += 1;
      pending.set(next, resolve);
      send({ type: "call", id: next, operation, input });
    }),
};
for await (const line of console) {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- the line is checked by the branches below
  const message = /** @type {{ type?: string, id?: number, input?: unknown, result?: OperationResult }} */ (
    JSON.parse(line)
  );
  if (message.type === "invoke") {
    Promise.resolve(plugin.default(message.input, core)).then(
      (value) => send({ type: "done", value }),
      (error) => send({ type: "failed", error: String(error instanceof Error ? error.message : error) }),
    );
  } else if (message.type === "result" && message.id !== undefined && message.result !== undefined) {
    pending.get(message.id)?.(message.result);
    pending.delete(message.id);
  }
}
