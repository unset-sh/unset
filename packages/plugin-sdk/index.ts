// What a plugin's backend module is given. Its default export is `(input, core) => result`; the plugin runner's
// isolate entry (apps/plugin-runner/src/workerd/entry.js) calls it once per run. The result and every input are JSON.

/** A Core operation's answer: its value, or why it was refused. */
export type OperationResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: "undeclared" | "invalid" | "denied" | "unavailable" };

/** How a run ended: the plugin's answer, or why there is none. Core's API and plugin runner both use this shape. */
export type RunOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: "failed" | "timeout" | "cancelled" | "crashed" | "protocol" | "unavailable" };

export type Core = {
  /** Calls a Core operation the manifest declares and the member granted, e.g. `profile.read@1`. */
  call(operation: string, input: unknown): Promise<OperationResult>;
};

export type Backend = (input: unknown, core: Core) => unknown;
