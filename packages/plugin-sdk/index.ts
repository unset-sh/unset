// What a plugin's backend module is given. Its default export is `(input, core) => result`; the plugin runner's
// isolate entry (apps/plugin-runner/src/workerd/entry.js) calls it once per run. The result and every input are JSON.

import type { EventName, Input, OperationName, Output } from "@unset-sh/plugin-contract";

/** A Core operation's answer: its value, `{}` when it has nothing to say, or why it was refused. */
export type OperationResult<Value = unknown> =
  | { readonly ok: true; readonly value: Value }
  | {
      readonly ok: false;
      readonly error: "undeclared" | "invalid" | "denied" | "not_found" | "too_large" | "rate_limited" | "unavailable";
    };

/** How a run ended: the plugin's answer, or why there is none. Core's API and plugin runner both use this shape. */
export type RunOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: "failed" | "timeout" | "cancelled" | "crashed" | "protocol" | "unavailable" };

export type Core = {
  /** Calls a Core operation the manifest declares and the member granted, e.g. `sh.unset.plugin.profile.read`. */
  call<O extends Exclude<OperationName, EventName>>(operation: O, input: Input<O>): Promise<OperationResult<Output<O>>>;
};

export type Backend = (input: unknown, core: Core) => unknown;
