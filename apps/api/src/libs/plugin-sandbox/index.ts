// The API's side of the plugin runner (apps/plugin-runner, its own process): one WebSocket per run, opened by the API.
// It carries the run out, each call the plugin makes to Core in and its answer out, and the outcome in. A call belongs to
// the run whose socket it arrives on: nothing it says names a run, a member or a plugin.
import { currentRequestId } from "@unset-sh/server-kit";
import type { Did } from "../../shared/identity/index.ts";
import {
  MAX_CALLS,
  type OperationResult,
  type PluginRunner,
  RUN_GRACE_MS,
  type RunCall,
  type RunOutcome,
} from "../../modules/plugins/broker.ts";

/** How long Core takes over one call before it answers `unavailable`. */
export const CALL_TIMEOUT_MS = 5_000;
/**
 * How long a call past that deadline may still hold its place, if its work has not ended by then. Longer than a storage
 * write can take: 10 s for its turn and 5 s for each of the store's three requests.
 */
export const CALL_HOLD_MS = 30_000;
/** Calls being worked on in this process, for every run together; past it a call answers `unavailable`. */
export const MAX_CALLS_IN_FLIGHT = 32;
/**
 * Calls being worked on for one member, in every run of theirs together, those answered late but still going included.
 * One more waits its turn within its own deadline, so neither a run that sends all its calls at once nor a member whose
 * own server is slow takes the places of the others.
 */
export const MAX_CALLS_PER_MEMBER = 4;
/** The largest call, as the JSON of its operation and input, in bytes; a larger one answers `unavailable`. */
export const MAX_CALL_BYTES = 32 * 1024;
/**
 * The largest answer to a call, as its JSON, in bytes; a larger one is answered `unavailable`. Twice all a plugin may
 * store for one member, and half of what the runner takes.
 */
export const MAX_ANSWER_BYTES = 512 * 1024;

/** The largest message a runner sends, in characters: an outcome of 1 MiB and what is around it. A longer one is not read. */
export const MAX_MESSAGE_LENGTH = 2 * 1024 * 1024;

const unavailable: OperationResult = { ok: false, error: "unavailable" };

type Message = {
  readonly type?: unknown;
  readonly id?: unknown;
  readonly operation?: unknown;
  readonly input?: unknown;
  readonly outcome?: RunOutcome;
};

export type PluginRunnerOptions = {
  readonly url: string;
  readonly timeoutMs: number;
  /** CALL_TIMEOUT_MS unless a test shortens it. */
  readonly callTimeoutMs?: number;
  /** CALL_HOLD_MS unless a test shortens it. */
  readonly callHoldMs?: number;
  /**
   * Told how each call was answered and how long it took, and again as `abandoned` when its work is still going at
   * CALL_HOLD_MS: never whose it was or what it asked.
   */
  readonly onCall?: (fields: { readonly reason: string; readonly ms: number }) => void;
};

/** The WebSocket goes to the one configured origin; the egress guard has no WebSocket form. */
export function createPluginRunner(options: PluginRunnerOptions): PluginRunner {
  const base = options.url.replace(/\/$/, "");
  let inFlight = 0;
  const members = new Map<Did, { held: number; readonly waiting: (() => void)[] }>();

  /** Waits for one of the member's places; false when `late` aborted first. */
  const memberPlace = async (member: Did, late: AbortSignal): Promise<boolean> => {
    const mine = members.get(member) ?? { held: 0, waiting: [] };
    members.set(member, mine);
    if (mine.held < MAX_CALLS_PER_MEMBER) {
      mine.held += 1;
      return true;
    }
    return new Promise((resolve) => {
      const settle = (got: boolean) => {
        late.removeEventListener("abort", giveUp);
        mine.waiting.splice(mine.waiting.indexOf(turn), 1);
        resolve(got);
      };
      const turn = () => settle(true);
      const giveUp = () => settle(false);
      late.addEventListener("abort", giveUp);
      mine.waiting.push(turn);
    });
  };
  /** Hands the member's place to their next waiting call, or frees it. */
  const giveMemberPlace = (member: Did) => {
    const mine = members.get(member);
    if (mine === undefined) return;
    const next = mine.waiting[0];
    if (next !== undefined) return next();
    mine.held -= 1;
    if (mine.held === 0) members.delete(member);
  };

  /**
   * One call's work, once the member has a place for it. It holds its places until it ends or CALL_HOLD_MS is over.
   * `late` tells it the answer went out without it, so it starts no further step; a step already sent to another service
   * may still take effect.
   */
  const worked = async (
    call: RunCall,
    member: Did,
    { operation, input }: Message,
    late: AbortSignal,
  ): Promise<OperationResult> => {
    if (!(await memberPlace(member, late))) return unavailable;
    if (inFlight >= MAX_CALLS_IN_FLIGHT) {
      giveMemberPlace(member);
      return unavailable;
    }
    const started = performance.now();
    let holding = true;
    const release = () => {
      if (!holding) return;
      holding = false;
      inFlight -= 1;
      giveMemberPlace(member);
    };
    inFlight += 1;
    const abandon = setTimeout(() => {
      release();
      options.onCall?.({ reason: "abandoned", ms: Math.round(performance.now() - started) });
    }, options.callHoldMs ?? CALL_HOLD_MS);
    try {
      return await call(operation, input, late);
    } catch {
      return unavailable;
    } finally {
      clearTimeout(abandon);
      release();
    }
  };

  /** Core's answer to one call, within its deadline. */
  const answer = async (call: RunCall, member: Did, message: Message): Promise<OperationResult> => {
    const { operation, input } = message;
    if (Buffer.byteLength(JSON.stringify({ operation, input })) > MAX_CALL_BYTES) return unavailable;
    const deadline = new AbortController();
    const late = Promise.withResolvers<OperationResult>();
    const timer = setTimeout(() => {
      deadline.abort();
      late.resolve(unavailable);
    }, options.callTimeoutMs ?? CALL_TIMEOUT_MS);
    try {
      return await Promise.race([worked(call, member, message, deadline.signal), late.promise]);
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    timeoutMs: options.timeoutMs,
    run(plugin, module, input, call, signal, member) {
      return new Promise<RunOutcome>((resolve) => {
        const reqId = currentRequestId();
        const ws = new WebSocket(`${base.replace(/^http/, "ws")}/run`);
        let done = false;
        let calls = 0;
        const finish = (outcome: RunOutcome) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", stop);
          // The runner ends a run whose socket closes.
          ws.close();
          resolve(outcome);
        };
        const stop = () => finish({ ok: false, error: "unavailable" });
        const reply = async (message: Message) => {
          const started = performance.now();
          let result = await answer(call, member, message);
          if (Buffer.byteLength(JSON.stringify(result)) > MAX_ANSWER_BYTES) result = unavailable;
          options.onCall?.({ reason: result.ok ? "ok" : result.error, ms: Math.round(performance.now() - started) });
          // The run may have ended while Core worked: its socket is closed then, and the answer goes nowhere.
          if (!done) ws.send(JSON.stringify({ type: "answer", id: message.id, result }));
        };
        // The runner stops the run at timeoutMs; this covers a runner that stops answering.
        const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), options.timeoutMs + RUN_GRACE_MS);
        ws.onopen = () =>
          ws.send(
            JSON.stringify({
              type: "run",
              plugin,
              module,
              input,
              timeoutMs: options.timeoutMs,
              reqId,
            }),
          );
        ws.onmessage = (event) => {
          if (done) return;
          const text = String(event.data);
          if (text.length > MAX_MESSAGE_LENGTH) return finish({ ok: false, error: "protocol" });
          let message: Message;
          try {
            message = JSON.parse(text) as Message;
          } catch {
            return finish({ ok: false, error: "protocol" });
          }
          if (message.type === "outcome" && message.outcome !== undefined) return finish(message.outcome);
          // The runner numbers a run's calls from 1 and denies those past MAX_CALLS itself, so a repeated, skipped or
          // higher number is not a runner's.
          if (message.type !== "call" || message.id !== calls + 1 || calls >= MAX_CALLS)
            return finish({ ok: false, error: "protocol" });
          calls += 1;
          void reply(message);
        };
        ws.onerror = stop;
        ws.onclose = stop;
        if (signal?.aborted === true) stop();
        else signal?.addEventListener("abort", stop);
      });
    },
  };
}
