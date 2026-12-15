// What server.ts and the SvelteKit side share once per process: the shared rate-limit store, shutdown, the refusal
// page's stylesheet, the agents' lane and which requests the hook logged. server.ts publishes it on globalThis before it imports the built handler,
// because importing the handler runs SvelteKit's init, which loads the hooks. This file has no side effects, so both
// sides can import it.
import type { IncomingMessage } from "node:http";
import type { AgentLane } from "./agents/paths.ts";
import type { CloseHook } from "./http/index.ts";
import type { SharedBuckets } from "./http/limits/shared-limit.ts";

/** What the SvelteKit side registers for shutdown: `draining` runs first (health answers 503), `close` after drain. */
export type Shutdown = { readonly draining: (() => void)[]; readonly close: CloseHook[] };

export type ProcessNote = {
  /** The build's stylesheet path, for the gate's refusal page; absent, it is plain. server.ts sets it once before it listens. */
  stylesheet?: string | undefined;
  /** The shared rate-limit store, when VALKEY_URL names one. server.ts builds it because Bun's client cannot load in Vite; under `vite dev` there is none. */
  readonly sharedBuckets?: SharedBuckets;
  readonly shutdown: Shutdown;
  /** Agents' protocol calls, which server.ts sends here past SvelteKit; the init hook sets it (compose.ts). */
  agentLane?: AgentLane;
  /** The requests the hook wrote a log line for (adapter-node's `platform.req`); server.ts logs a refusal it did not. */
  readonly logged: WeakSet<IncomingMessage>;
};

export const NOTE_KEY = Symbol.for("unset.web");

export const publishedNote = (): ProcessNote | undefined =>
  (globalThis as Record<symbol, unknown>)[NOTE_KEY] as ProcessNote | undefined;
