// Plugin runs in workerd: every run gets its own workerd process, in its own private folder, holding one new isolate with
// no network and no bindings. However the run ends, its process is killed and its folder removed before `run` answers,
// so nothing of one run is there for the next. See docs/isolation.md.
import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import workerdBinary from "workerd";
import type { RunOutcome } from "@unset-sh/plugin-sdk";
import { BodyTooLargeError, readCapped } from "@unset-sh/server-kit";

const HERE = join(import.meta.dirname, "workerd");
const ENTRY = await Bun.file(join(HERE, "entry.js")).text();
const MAX_ANSWER = 1 << 20;
/** The largest call a plugin may send Core: twice what Core's own listener takes, so Core is the one that refuses. */
export const MAX_CALL = 64 * 1024;
/**
 * Calls of one run that reach Core: the contract's LIMITS.callsPerRun, which Core enforces too. A copy, since the image
 * holds no plugin-contract; workerd.test.ts keeps the two equal.
 */
export const MAX_CALLS = 50;
const READY_MS = 5_000;

/** One call a plugin makes to Core: only its operation and input pass on, numbered within its run. */
export type Call = { readonly id: number; readonly operation: unknown; readonly input: unknown };

export type WorkerdSettings = {
  /**
   * The workerd binary; the `workerd` package's own by default. Never its `bin/workerd`: that is a Node shim that
   * starts the binary as a child, so killing the shim would leave a spinning plugin running.
   */
  readonly binary?: string;
  /** Reports each failed run's error and workerd's output, console logs included. Never with members' data. */
  readonly debug?: boolean;
  /** Where reports go: standard error by default. */
  readonly report?: (line: string) => void;
  /** The parent of the runner's private directory: the system's temporary directory by default. */
  readonly tmp?: string;
};

export type WorkerdRunRequest = {
  /** The plugin's name, for a developer's report only. */
  readonly plugin: string;
  /** The plugin's backend, one bundled ES module. */
  readonly backend: string;
  readonly input: unknown;
  readonly timeoutMs: number;
  /** Each of the plugin's first MAX_CALLS calls, until the run ends; the answer goes back to it. */
  readonly onCall: (call: Call) => Promise<unknown>;
  readonly signal?: AbortSignal;
};

/** The config of one run's workerd process: the trusted host worker, and the run's own callback socket as its only outbound. The
 * sockets are named from the process's working folder, the run's own: a unix socket's whole path is limited, to 104 bytes
 * on macOS, whose temporary folder is long. */
export const config = (debug: boolean) => `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "host", worker = .host),
    (name = "runner", external = (address = "unix:r.sock", http = ())),
  ],
  sockets = [(name = "http", address = "unix:h.sock", http = (), service = "host")],
);
const host :Workerd.Worker = (
  modules = [(name = "host.js", esModule = embed "../host.js")],
  compatibilityDate = "2026-11-01",
  compatibilityFlags = ["fetch_redirect_error"],
  bindings = [
    (name = "LOADER", workerLoader = ()),
    (name = "RUNNER", service = "runner"),
    (name = "DEBUG", json = "${debug}"),
  ],
  globalOutbound = "runner",
);
`;

/** Answers one plugin call to Core; a call over MAX_CALL or not JSON never reaches the handler. */
export async function answerCall(
  request: Request,
  handler: (operation: unknown, input: unknown) => Promise<unknown>,
  report: (line: string) => void,
): Promise<Response> {
  let call: { operation?: unknown; input?: unknown };
  try {
    call = JSON.parse(new TextDecoder().decode(await readCapped(request, MAX_CALL))) as typeof call;
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      report("plugin call refused: over MAX_CALL");
      return Response.json({ ok: false, error: "unavailable" }, { status: 413 });
    }
    if (!(error instanceof SyntaxError)) throw error;
    report("plugin call refused: not JSON");
    return Response.json({ ok: false, error: "unavailable" }, { status: 400 });
  }
  return Response.json(await handler(call.operation, call.input));
}

type RunProcess = {
  readonly child: Bun.Subprocess;
  /** The last of what it printed, for the report of a process that never started. */
  readonly output: { readonly tail: string };
  readonly done: Promise<unknown>;
};

const refused = <E extends "denied" | "unavailable">(error: E) => ({ ok: false, error }) as const;
/** How a run that was stopped ended: past its deadline, or cancelled. */
const stopped = (stop: AbortSignal): RunOutcome => ({
  ok: false,
  error: stop.reason === "timeout" ? "timeout" : "cancelled",
});

export async function createWorkerdRunner(settings: WorkerdSettings = {}) {
  const binary = settings.binary ?? workerdBinary;
  const debug = settings.debug ?? false;
  const report = settings.report ?? ((line: string) => process.stderr.write(`${line}\n`));
  const dir = await mkdtemp(join(settings.tmp ?? tmpdir(), "unset-workerd-"));
  await chmod(dir, 0o700);
  await copyFile(join(HERE, "host.js"), join(dir, "host.js"));

  let runs = 0;
  let closed = false;
  /** Every run not yet cleaned up, each with the way to cancel it. */
  const live = new Map<Promise<RunOutcome>, () => void>();

  /** Starts a run's process with an empty environment. `done` settles once it has exited and its output is read. */
  const spawn = (plugin: string, file: string): RunProcess => {
    const child = Bun.spawn([binary, "serve", file, "--experimental"], {
      cwd: dirname(file),
      env: {},
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = { tail: "" };
    const read = async (stream: ReadableStream<Uint8Array<ArrayBuffer>>) => {
      for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
        if (debug) for (const line of chunk.split("\n")) if (line !== "") report(`plugin ${plugin}: ${line}`);
        output.tail = (output.tail + chunk).slice(-2_000);
      }
    };
    return { child, output, done: Promise.all([child.exited, read(child.stdout), read(child.stderr)]) };
  };

  /** Waits until the process answers on its socket; false when it exits or stays silent for READY_MS. */
  const ready = async (child: Bun.Subprocess, socket: string, signal: AbortSignal): Promise<boolean> => {
    const until = performance.now() + READY_MS;
    while (performance.now() < until && child.exitCode === null && child.signalCode === null && !signal.aborted) {
      const up = await fetch("http://host/health", { unix: socket, method: "HEAD", signal } as RequestInit).then(
        () => true,
        () => false,
      );
      if (up) return true;
      await Bun.sleep(5);
    }
    return false;
  };

  /** Sends the run to its process and reads how it ended. A connection lost under a started run is a crash. */
  const invoke = async (request: WorkerdRunRequest, socket: string, signal: AbortSignal): Promise<RunOutcome> => {
    let bytes: Uint8Array;
    try {
      const answer = await fetch("http://host/", {
        unix: socket,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entry: ENTRY, backend: request.backend, input: request.input }),
        signal,
      } as RequestInit);
      bytes = await readCapped(answer, MAX_ANSWER, signal);
    } catch (error) {
      if (signal.aborted) return stopped(signal);
      return { ok: false, error: error instanceof BodyTooLargeError ? "protocol" : "crashed" };
    }
    let message: { type?: unknown; value?: unknown; detail?: unknown };
    try {
      message = JSON.parse(new TextDecoder().decode(bytes)) as typeof message;
    } catch {
      return { ok: false, error: "protocol" };
    }
    if (message.type === "done") return { ok: true, value: message.value ?? null };
    if (message.type !== "failed") return { ok: false, error: "protocol" };
    if (debug) report(`plugin ${request.plugin} failed: ${String(message.detail)}`);
    return { ok: false, error: "failed" };
  };

  /** The outcome of the one run `own` was started for. */
  const outcomeOf = async (own: RunProcess, request: WorkerdRunRequest, socket: string, stop: AbortSignal) => {
    if (await ready(own.child, socket, stop)) return await invoke(request, socket, stop);
    if (stop.aborted) return stopped(stop);
    own.child.kill("SIGKILL");
    await own.done;
    const said = own.output.tail.trim() || `exit ${own.child.exitCode}`;
    report(`workerd did not start for plugin ${request.plugin}: ${said}`);
    return refused("unavailable");
  };

  /** One run in `own`, a folder that is its alone, until the plugin answers or `stop` ends it. */
  const runIn = async (own: string, request: WorkerdRunRequest, stop: AbortSignal): Promise<RunOutcome> => {
    const hostSocket = join(own, "h.sock");
    const callbackSocket = join(own, "r.sock");
    const file = join(own, "c.capnp");
    await mkdir(own, { mode: 0o700 });
    await Bun.write(file, config(debug));
    if (stop.aborted) return stopped(stop);
    let calls = 0;
    let over = false;
    const call = async (operation: unknown, input: unknown) => {
      if (over || stop.aborted) return refused("unavailable");
      calls += 1;
      if (calls > MAX_CALLS) return refused("denied");
      return request.onCall({ id: calls, operation, input }).catch(() => refused("unavailable"));
    };
    // Only this run's process is given this socket, so a call on it is this run's: nothing a call says names a run.
    // `answerCall` counts the bytes and reports a call over its cap.
    // ast-grep-ignore: listener-names-body-cap
    const callbacks = Bun.serve({ unix: callbackSocket, fetch: (sent) => answerCall(sent, call, report) });
    let started: RunProcess | undefined;
    try {
      started = spawn(request.plugin, file);
      return await outcomeOf(started, request, hostSocket, stop);
    } finally {
      // First, so a call still in the socket when the run ends goes nowhere.
      over = true;
      // The isolate may still be running, whatever it answered: only killing its process stops it.
      started?.child.kill("SIGKILL");
      await started?.done;
      await callbacks.stop(true);
    }
  };

  const start = async (request: WorkerdRunRequest, stop: AbortController): Promise<RunOutcome> => {
    const timer = setTimeout(() => stop.abort("timeout"), request.timeoutMs);
    const cancel = () => stop.abort("cancelled");
    if (request.signal?.aborted) cancel();
    request.signal?.addEventListener("abort", cancel, { once: true });
    runs += 1;
    const own = join(dir, String(runs));
    try {
      return await runIn(own, request, stop.signal);
    } catch (error) {
      report(`run not started for plugin ${request.plugin}: ${error instanceof Error ? error.name : "unknown"}`);
      return refused("unavailable");
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", cancel);
      await rm(own, { recursive: true, force: true });
    }
  };

  /** Runs a plugin once. Answers after the run's process has exited and its folder is gone. */
  const run = async (request: WorkerdRunRequest): Promise<RunOutcome> => {
    if (closed) return { ok: false, error: "unavailable" };
    const stop = new AbortController();
    const running = start(request, stop);
    live.set(running, () => stop.abort("cancelled"));
    try {
      return await running;
    } finally {
      live.delete(running);
    }
  };

  /** Takes no more runs and waits for those under way to end by themselves. */
  const finish = async () => {
    closed = true;
    await Promise.allSettled(live.keys());
  };

  /** Cancels every run, waits for each to be cleaned up, and takes no more. */
  const close = async () => {
    closed = true;
    for (const cancel of live.values()) cancel();
    await Promise.all(live.keys());
    await rm(dir, { recursive: true, force: true });
  };

  /** Whether it takes runs: until a stop begins. */
  const takesRuns = () => !closed;

  return { run, takesRuns, finish, close };
}

export type WorkerdRunner = Awaited<ReturnType<typeof createWorkerdRunner>>;
