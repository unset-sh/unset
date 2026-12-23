// The runner's HTTP side: the WebSocket `/run` carries one run of a package's module. The API sends the run, the runner
// sends each Core call the plugin makes and reads its answer, and the outcome ends it. The socket is what says whose run
// a call is, so no message names one. It checks no caller: the API is its only one.
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { isRequestId, probeAnswer } from "@unset-sh/server-kit";
import type { Call, WorkerdRunner } from "./workerd.ts";

const MAX_TIMEOUT_MS = 30_000;
/** A run's time when its message names none: what the API gives each run (plugin-contract LIMITS.runMs). */
const RUN_MS = 10_000;
/** How long a runner told to stop lets the runs under way go on; whatever still runs then is cancelled. */
export const FINISH_MS = RUN_MS + 1_000;
/** How long the whole stop may take. Its container gets longer before it is killed (deploy/services/unset). */
export const STOP_WITHIN_MS = FINISH_MS + 4_000;
/** How long the runner waits for Core's answer to one call: Core's own deadline plus room for the network. */
const ANSWER_TIMEOUT_MS = 6_000;
/** The largest message Core may answer a call with; past it the plugin is answered `unavailable`. */
const MAX_ANSWER = 1 << 20;
/** A package's name: the SHA-256 of its index. */
const PLUGIN = /^[0-9a-f]{64}$/;
/** Runs at once across every plugin, each a workerd process; a run past it answers `unavailable`. */
export const MAX_RUNS = 4;
/** Runs at once of one plugin, so no plugin takes every slot; a run past it answers `unavailable`. */
export const MAX_PER_PLUGIN = 2;

const unavailable = { ok: false, error: "unavailable" } as const;

/** One API connection: the run it carries once asked for, and the plugin's calls waiting for Core's answer, by id. */
type Connection = {
  readonly abort: AbortController;
  readonly waiting: Map<number, (answer: unknown) => void>;
  asked: boolean;
};
type Socket = Bun.ServerWebSocket<Connection>;

type RunMessage = {
  readonly plugin: string;
  readonly module: string;
  readonly input: unknown;
  readonly timeoutMs: number;
  readonly reqId?: string;
};

/** One line per run: how it ended, how long it took and the request id the API gave it. */
export type Report = (fields: { readonly reason: string; readonly ms: number; readonly reqId?: string }) => void;

function parseMessage(raw: string): Readonly<Record<string, unknown>> | null {
  try {
    const message: unknown = JSON.parse(raw);
    return typeof message === "object" && message !== null ? (message as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseRun(message: Readonly<Record<string, unknown>>): RunMessage | null {
  const { type, plugin, module, timeoutMs, reqId, token, calls } = message;
  if (type !== "run" || typeof plugin !== "string" || !PLUGIN.test(plugin) || typeof module !== "string") return null;
  // An API that sends a token and does not say `calls: "socket"` waits for the calls on a listener of its own.
  if (token !== undefined && calls !== "socket") return null;
  return {
    plugin,
    module,
    input: message.input,
    timeoutMs: typeof timeoutMs === "number" ? Math.min(timeoutMs, MAX_TIMEOUT_MS) : RUN_MS,
    ...(isRequestId(reqId) ? { reqId } : {}),
  };
}

/** Sends one call to Core over the run's socket; `unavailable` when no answer comes in time or the socket closes. */
function askCore(ws: Socket, { id, operation, input }: Call): Promise<unknown> {
  const { waiting, abort } = ws.data;
  if (abort.signal.aborted) return Promise.resolve(unavailable);
  return new Promise((resolve) => {
    const settle = (answer: unknown) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(answer);
    };
    const timer = setTimeout(() => settle(unavailable), ANSWER_TIMEOUT_MS);
    waiting.set(id, settle);
    ws.send(JSON.stringify({ type: "call", id, operation, input }));
  });
}

export function runnerServer(isolates: WorkerdRunner, report: Report = () => undefined) {
  let running = 0;
  const perPlugin = new Map<string, number>();
  // Not ready while a stop lets the last runs finish, though still alive.
  const health = probeAnswer(() => Promise.resolve(isolates.takesRuns()));

  /** Takes one of the slots for `plugin`, or answers null when none is free; the slot frees when called. */
  const takeSlot = (plugin: string): (() => void) | null => {
    const ofPlugin = perPlugin.get(plugin) ?? 0;
    if (running >= MAX_RUNS || ofPlugin >= MAX_PER_PLUGIN) return null;
    running += 1;
    perPlugin.set(plugin, ofPlugin + 1);
    return () => {
      running -= 1;
      const left = (perPlugin.get(plugin) ?? 1) - 1;
      if (left === 0) perPlugin.delete(plugin);
      else perPlugin.set(plugin, left);
    };
  };

  const start = async (ws: Socket, { plugin, module, input, timeoutMs, reqId }: RunMessage): Promise<void> => {
    const started = performance.now();
    const ended = (reason: string) =>
      report({ reason, ms: Math.round(performance.now() - started), ...(reqId === undefined ? {} : { reqId }) });
    const free = takeSlot(plugin);
    if (free === null) {
      ended("unavailable");
      ws.send(JSON.stringify({ type: "outcome", outcome: unavailable }));
      return ws.close();
    }
    let outcome: RunOutcome;
    try {
      outcome = await isolates.run({
        plugin,
        backend: module,
        input,
        timeoutMs,
        signal: ws.data.abort.signal,
        onCall: (call) => askCore(ws, call),
      });
    } catch {
      ended("failed");
      return ws.close();
    } finally {
      free();
    }
    ended(outcome.ok ? "ok" : outcome.error);
    ws.send(JSON.stringify({ type: "outcome", outcome }));
    ws.close();
  };

  /** Core's answer to one call; false when the message is not one. An answer nobody waits for any more is dropped. */
  const answer = (ws: Socket, raw: string): boolean => {
    const message = parseMessage(raw);
    if (message?.type !== "answer" || typeof message.id !== "number") return false;
    ws.data.waiting.get(message.id)?.(raw.length > MAX_ANSWER ? unavailable : message.result);
    return true;
  };

  return {
    fetch(request: Request, server: Bun.Server<Connection>) {
      const url = new URL(request.url);
      if (url.pathname === "/health" || url.pathname === "/health/live") return health(request);
      const data = { abort: new AbortController(), waiting: new Map(), asked: false };
      if (url.pathname === "/run" && server.upgrade(request, { data })) return undefined;
      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: 2 << 20,
      message(ws: Socket, raw: string | Buffer) {
        const text = String(raw);
        if (ws.data.asked) return answer(ws, text) ? undefined : ws.close(1003);
        ws.data.asked = true;
        const run = parseRun(parseMessage(text) ?? {});
        if (run === null) return ws.close(1003);
        void start(ws, run);
      },
      close(ws: Socket) {
        ws.data.abort.abort();
        for (const settle of ws.data.waiting.values()) settle(unavailable);
      },
    },
  };
}
