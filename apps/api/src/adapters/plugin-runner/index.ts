// Runs one plugin backend call in its own container: no network, a read-only root and package, no capabilities, no
// host environment or secrets, bounded memory, CPU and processes, killed at its deadline. Its only way out is the
// container's stdin and stdout, which carry calls to the broker. The broker was made for one installation, so who the
// plugin acts for is fixed by which container is talking, never by what it says.
// Flags: https://docs.docker.com/reference/cli/docker/container/run/ (Docker Engine 29).
import { join } from "node:path";
import type { Manifest, OperationResult } from "../../domains/plugins/index.ts";

/** Bun 1.4.5 distroless, the API image's base (apps/chat-door/Dockerfile). */
const IMAGE = "oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a";
const RUN_JS = join(import.meta.dirname, "run.js");
const MAX_LINE = 1 << 20;

export type RunOptions = {
  /** The unpacked package; mounted read-only. */
  readonly dir: string;
  readonly manifest: Manifest;
  readonly input: unknown;
  readonly broker: (operation: unknown, input: unknown) => Promise<OperationResult>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
};

export type RunOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: "failed" | "timeout" | "cancelled" | "crashed" | "protocol" };

export async function runPlugin(options: RunOptions): Promise<RunOutcome> {
  const name = `unset-plugin-${crypto.randomUUID()}`;
  const proc = Bun.spawn(
    [
      "docker",
      "run",
      "--rm",
      "-i",
      `--name=${name}`,
      "--network=none",
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--user=65534:65534",
      "--pids-limit=32",
      "--memory=64m",
      "--memory-swap=64m",
      "--cpus=0.5",
      `--volume=${options.dir}:/plugin:ro`,
      `--volume=${RUN_JS}:/core/run.js:ro`,
      IMAGE,
      "/core/run.js",
      `/plugin/${options.manifest.backend}`,
    ],
    // The docker client gets PATH and its own context only; the container gets no host variable at all.
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DOCKER_HOST: process.env.DOCKER_HOST ?? "" },
    },
  );
  const send = (message: unknown) => {
    try {
      proc.stdin.write(`${JSON.stringify(message)}\n`);
      void proc.stdin.flush();
    } catch {
      // The container is gone; its outcome is already decided.
    }
  };
  // Ending the docker client leaves the container running, so a stop kills the container by name.
  const kill = () => Bun.spawn(["docker", "kill", name], { stdout: "ignore", stderr: "ignore" }).exited;

  let stop: (outcome: RunOutcome) => void = () => {};
  const stopped = new Promise<RunOutcome>((resolve) => (stop = resolve));
  const timer = setTimeout(() => stop({ ok: false, error: "timeout" }), options.timeoutMs);
  const cancel = () => stop({ ok: false, error: "cancelled" });
  options.signal?.addEventListener("abort", cancel, { once: true });

  const talk = async (): Promise<RunOutcome> => {
    send({ type: "invoke", input: options.input });
    let buffer = "";
    for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      if (buffer.length > MAX_LINE) return { ok: false, error: "protocol" };
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: { type?: unknown; id?: unknown; operation?: unknown; input?: unknown; value?: unknown };
        try {
          message = JSON.parse(line) as typeof message;
        } catch {
          return { ok: false, error: "protocol" };
        }
        if (message.type === "done") return { ok: true, value: message.value };
        if (message.type === "failed") return { ok: false, error: "failed" };
        if (message.type !== "call" || typeof message.id !== "number") return { ok: false, error: "protocol" };
        // Only the operation and its input are read; any other field the plugin adds is ignored.
        const id = message.id;
        void options
          .broker(message.operation, message.input)
          .catch((): OperationResult => ({ ok: false, error: "unavailable" }))
          .then((result) => send({ type: "result", id, result }));
      }
    }
    return { ok: false, error: "crashed" };
  };

  try {
    return await Promise.race([talk(), stopped]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
    await kill();
    await proc.exited;
  }
}
