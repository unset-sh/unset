// Plugin calls in workerd isolates (main.ts): each run's outcome (RunOutcome), the calls it makes to Core (Call), its
// deadline and cancel.
//
// Each plugin gets its own workerd process, started on its first run and supervised here. Inside it, every run is a
// new isolate with no network and no bindings (workerd/host.js). Open-source workerd enforces no CPU or memory limit
// on an isolate (src/workerd/server/factory/single-tenant-policy.h, workerd 1.20261202.1: "no limits"), so a run that
// spins or allocates would hold or crash the whole process. The process is therefore the unit of containment: a run
// past its deadline, or cancelled, kills its plugin's process, which also ends that plugin's other runs in flight,
// and the next run starts a new one. Other plugins never share it.
//
// workerd talks to this process over unix sockets in a private directory: the host worker listens on one, and calls
// back on another, which answers only a run id this process issued. Socket names are short, since a unix socket's
// path is limited (104 bytes on macOS, whose temporary directory is long).
//
// workerd's output can carry what a plugin logged about a member, so it is dropped, except that a process that never
// started reports why. With `debug`, for a developer's own machine, a failed run's error and everything workerd prints,
// the plugins' console output included, go to the report.
import { writeFileSync } from "node:fs";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import workerdBinary from "workerd";
import type { RunOutcome } from "@unset-sh/plugin-sdk";

const HERE = join(import.meta.dirname, "workerd");
const ENTRY = await Bun.file(join(HERE, "entry.js")).text();
const MAX_ANSWER = 1 << 20;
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
  /** The plugin's name: its runs share a process, and only theirs. */
  readonly plugin: string;
  /** The plugin's backend, one bundled ES module. */
  readonly backend: string;
  readonly input: unknown;
  readonly timeoutMs: number;
  /** Each call the plugin makes; the answer goes back to it. */
  readonly onCall: (call: Call) => Promise<unknown>;
  readonly signal?: AbortSignal;
};

type PluginProcess = {
  readonly child: Bun.Subprocess;
  readonly socket: string;
  readonly ready: Promise<void>;
  /** Settles each run in flight on this process when it exits. */
  readonly runs: Set<(outcome: RunOutcome) => void>;
};

const config = (
  hostSocket: string,
  callbackSocket: string,
  debug: boolean,
) => `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "host", worker = .host),
    (name = "runner", external = (address = "unix:${callbackSocket}", http = ())),
  ],
  sockets = [(name = "http", address = "unix:${hostSocket}", http = (), service = "host")],
);
const host :Workerd.Worker = (
  modules = [(name = "host.js", esModule = embed "host.js")],
  compatibilityDate = "2026-11-01",
  bindings = [
    (name = "LOADER", workerLoader = ()),
    (name = "RUNNER", service = "runner"),
    (name = "DEBUG", json = "${debug}"),
  ],
  globalOutbound = "runner",
);
`;

export async function createWorkerdRunner(settings: WorkerdSettings = {}) {
  const binary = settings.binary ?? workerdBinary;
  const debug = settings.debug ?? false;
  const report = settings.report ?? ((line: string) => process.stderr.write(`${line}\n`));
  const dir = await mkdtemp(join(settings.tmp ?? tmpdir(), "unset-workerd-"));
  await chmod(dir, 0o700);
  await copyFile(join(HERE, "host.js"), join(dir, "host.js"));

  /** Each run's call handler, by the run id this process gave it. */
  const pending = new Map<string, (operation: unknown, input: unknown) => Promise<unknown>>();
  const callbackSocket = join(dir, "r.sock");
  let started = 0;
  const callbacks = Bun.serve({
    unix: callbackSocket,
    async fetch(request) {
      const handler = pending.get(request.headers.get("x-run") ?? "");
      if (handler === undefined || new URL(request.url).pathname !== "/call")
        return new Response(null, { status: 404 });
      const { operation, input } = (await request.json()) as { operation?: unknown; input?: unknown };
      return Response.json(await handler(operation, input));
    },
  });

  const processes = new Map<string, PluginProcess>();

  // Synchronous up to the spawn, so two first runs of one plugin at once start one process.
  const start = (plugin: string): PluginProcess => {
    started += 1;
    const socket = join(dir, `${started}.sock`);
    const file = join(dir, `${started}.capnp`);
    writeFileSync(file, config(socket, callbackSocket, debug));
    const child = Bun.spawn([binary, "serve", file, "--experimental"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = { tail: "" };
    for (const stream of [child.stdout, child.stderr])
      void (async () => {
        for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
          if (debug) for (const line of chunk.split("\n")) if (line !== "") report(`plugin ${plugin}: ${line}`);
          output.tail = (output.tail + chunk).slice(-2_000);
        }
      })();
    const runs = new Set<(outcome: RunOutcome) => void>();
    void child.exited.then(() => {
      if (processes.get(plugin)?.child === child) processes.delete(plugin);
      for (const settle of runs) settle({ ok: false, error: "crashed" });
      void rm(file, { force: true });
    });
    const ready = (async () => {
      const until = performance.now() + READY_MS;
      while (performance.now() < until && child.exitCode === null) {
        const up = await fetch("http://host/health", { unix: socket, method: "HEAD" } as RequestInit).then(
          () => true,
          () => false,
        );
        if (up) return;
        await Bun.sleep(5);
      }
      child.kill("SIGKILL");
      await child.exited;
      report(`workerd did not start for plugin ${plugin}: ${output.tail.trim() || `exit ${child.exitCode}`}`);
      throw new Error("workerd did not start");
    })();
    return { child, socket, ready, runs };
  };

  /** Kills a plugin's process. It may not have exited yet, so it leaves the map now and takes no new run. */
  const kill = (plugin: string, owner: PluginProcess) => {
    if (processes.get(plugin) === owner) processes.delete(plugin);
    owner.child.kill("SIGKILL");
  };

  const processFor = async (plugin: string): Promise<PluginProcess> => {
    let found = processes.get(plugin);
    if (found === undefined) {
      found = start(plugin);
      processes.set(plugin, found);
    }
    await found.ready;
    return found;
  };

  const run = async (request: WorkerdRunRequest): Promise<RunOutcome> => {
    let settle: (outcome: RunOutcome) => void = () => {};
    const settled = new Promise<RunOutcome>((resolve) => (settle = resolve));
    const id = crypto.randomUUID();
    let next = 0;
    pending.set(id, (operation, input) => {
      next += 1;
      // Only the operation and its input pass on.
      return request.onCall({ id: next, operation, input }).catch(() => ({ ok: false, error: "unavailable" }));
    });
    const stop = new AbortController();
    let owner: PluginProcess | undefined;
    // Past the deadline or on cancel, the isolate may still be running: only killing its process stops it.
    const end = (outcome: RunOutcome) => {
      settle(outcome);
      if (owner !== undefined) kill(request.plugin, owner);
    };
    const timer = setTimeout(() => end({ ok: false, error: "timeout" }), request.timeoutMs);
    const cancel = () => end({ ok: false, error: "cancelled" });
    if (request.signal?.aborted) cancel();
    request.signal?.addEventListener("abort", cancel, { once: true });

    const invoke = async (): Promise<RunOutcome> => {
      owner = await processFor(request.plugin);
      owner.runs.add(settle);
      const answer = await fetch("http://host/", {
        unix: owner.socket,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ run: id, entry: ENTRY, backend: request.backend, input: request.input }),
        signal: stop.signal,
      } as RequestInit);
      const text = await answer.text();
      if (text.length > MAX_ANSWER) return { ok: false, error: "protocol" };
      const message = JSON.parse(text) as { type?: unknown; value?: unknown; detail?: unknown };
      if (message.type === "done") return { ok: true, value: message.value ?? null };
      if (message.type === "failed") {
        if (debug) report(`plugin ${request.plugin} failed: ${String(message.detail)}`);
        return { ok: false, error: "failed" };
      }
      return { ok: false, error: "protocol" };
    };
    try {
      return await Promise.race([invoke().catch((): RunOutcome => ({ ok: false, error: "unavailable" })), settled]);
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", cancel);
      stop.abort();
      owner?.runs.delete(settle);
      pending.delete(id);
    }
  };

  const close = async () => {
    for (const { child } of processes.values()) child.kill("SIGKILL");
    await Promise.all([...processes.values()].map(({ child }) => child.exited));
    await callbacks.stop(true);
    await rm(dir, { recursive: true, force: true });
  };

  return { run, close, processes: () => processes.size };
}

export type WorkerdRunner = Awaited<ReturnType<typeof createWorkerdRunner>>;
