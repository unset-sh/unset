// The plugin runner (main.ts): each plugin call in its own container, started through the Docker
// Engine API on a unix socket. Only the runner process holds that socket; the API never does. The container has no
// network, a read-only root, no capabilities, an unprivileged user, and bounded memory, CPU and processes; it is
// killed at its deadline or on cancel, and removed when it stops. Its stdin and stdout are the only channel. This
// process has no egress guard and needs none: its one `fetch` goes to the Docker socket.
// Engine API v1.47+: https://docs.docker.com/reference/api/engine/version/v1.47/ (create, attach, start, kill, archive).
import type { RunOutcome } from "../../../packages/plugin-sdk/index.ts";

export type DockerSettings = {
  readonly socket: string;
  /** A container runtime installed on the host, e.g. gVisor's `runsc`; Docker's default when absent. */
  readonly runtime?: string;
};

const MAX_LINE = 1 << 20;
const MAX_FILE = 1 << 20;
/** A plugin image is named by its digest, so what runs is what was reviewed and nothing is pulled. */
export const PINNED = /^[a-z0-9./_-]+@sha256:[0-9a-f]{64}$|^sha256:[0-9a-f]{64}$/;

const engine = (s: DockerSettings, path: string, init: RequestInit = {}) =>
  fetch(`http://docker${path}`, { ...init, unix: s.socket } as RequestInit);

const containerName = () => `unset-plugin-${crypto.randomUUID()}`;

/** Creates the container under `name`, which stays its handle even when the answer to the create never arrives. */
const create = async (
  s: DockerSettings,
  image: string,
  body: object,
  name = containerName(),
  signal: AbortSignal | null = null,
): Promise<string | null> => {
  // An image VOLUME would mount a writable anonymous volume past ReadonlyRootfs, so such an image never runs.
  const inspected = await engine(s, `/images/${image}/json`, { signal });
  if (inspected.status !== 200) return null;
  const { Config } = (await inspected.json()) as { Config?: { Volumes?: object | null } };
  if (Object.keys(Config?.Volumes ?? {}).length > 0) return null;
  const response = await engine(s, `/containers/create?name=${name}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, Image: image }),
    signal,
  });
  if (response.status !== 201) return null;
  return ((await response.json()) as { Id: string }).Id;
};

const KILL_MS = 5_000;

const kill = async (s: DockerSettings, id: string) => {
  const signal = AbortSignal.timeout(KILL_MS);
  await engine(s, `/containers/${id}/kill`, { method: "POST", signal }).catch(() => undefined);
  await engine(s, `/containers/${id}?force=true&v=true`, { method: "DELETE", signal }).catch(() => undefined);
};

/** Reads one file of the package from the image, without starting anything. */
export async function readFile(s: DockerSettings, image: string, path: string): Promise<string | null> {
  if (!PINNED.test(image)) return null;
  const id = await create(s, image, { Entrypoint: ["/nonexistent"], NetworkDisabled: true }).catch(() => null);
  if (id === null) return null;
  try {
    const response = await engine(s, `/containers/${id}/archive?path=${encodeURIComponent(`/plugin/${path}`)}`);
    if (response.status !== 200) return null;
    const tar = new Uint8Array(await response.arrayBuffer());
    // One regular file: a 512-byte header whose size field is octal at offset 124, then the bytes.
    const size = Number.parseInt(new TextDecoder().decode(tar.subarray(124, 136)).replace(/\0.*$/s, "").trim(), 8);
    if (tar[156] !== 0x30 && tar[156] !== 0) return null;
    if (!Number.isSafeInteger(size) || size > MAX_FILE || 512 + size > tar.length) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(tar.subarray(512, 512 + size));
  } catch {
    return null;
  } finally {
    await kill(s, id);
  }
}

export type Call = { readonly id: number; readonly operation: unknown; readonly input: unknown };

export type RunRequest = {
  readonly image: string;
  readonly backend: string;
  readonly input: unknown;
  readonly timeoutMs: number;
  /** Each call the plugin makes; the answer is written back to it. */
  readonly onCall: (call: Call) => Promise<unknown>;
  readonly signal?: AbortSignal;
};

/** Opens the container's stdio: the raw stream Docker hands over after an HTTP upgrade on the socket. */
const attach = (
  s: DockerSettings,
  id: string,
  signal: AbortSignal,
  onStdout: (bytes: Uint8Array) => void,
  onEnd: () => void,
) =>
  new Promise<{ write(line: string): void; close(): void }>((resolve, reject) => {
    let head = "";
    let upgraded = false;
    const end = () => (upgraded ? onEnd() : reject(new Error("attach closed")));
    void Bun.connect({
      unix: s.socket,
      socket: {
        open(socket) {
          socket.write(
            `POST /containers/${id}/attach?stream=1&stdin=1&stdout=1&stderr=0 HTTP/1.1\r\n` +
              "Host: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n",
          );
        },
        data(socket, chunk) {
          if (upgraded) return onStdout(chunk);
          head += new TextDecoder().decode(chunk);
          const end = head.indexOf("\r\n\r\n");
          if (end < 0) return;
          if (!/^HTTP\/1\.1 (101|200)/.test(head)) {
            socket.end();
            return reject(new Error("attach refused"));
          }
          upgraded = true;
          const rest = new TextEncoder().encode(head.slice(end + 4));
          resolve({ write: (line) => void socket.write(line), close: () => socket.end() });
          if (rest.length > 0) onStdout(rest);
        },
        // Closed before the upgrade, the attach is refused; after it, the stream has ended.
        close: end,
        error: end,
      },
    }).then((socket) => {
      const stop = () => {
        socket.end();
        reject(new Error("attach stopped"));
      };
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    }, reject);
  });

export async function run(s: DockerSettings, request: RunRequest): Promise<RunOutcome> {
  if (!PINNED.test(request.image)) return { ok: false, error: "unavailable" };
  let settle: (outcome: RunOutcome) => void = () => {};
  const settled = new Promise<RunOutcome>((resolve) => (settle = resolve));
  // Once settled, every engine call still waiting is abandoned, so a silent engine cannot hold the run.
  const stop = new AbortController();
  void settled.then(() => stop.abort());
  const timer = setTimeout(() => settle({ ok: false, error: "timeout" }), request.timeoutMs);
  const cancel = () => settle({ ok: false, error: "cancelled" });
  if (request.signal?.aborted) cancel();
  request.signal?.addEventListener("abort", cancel, { once: true });
  const name = containerName();
  const container = create(
    s,
    request.image,
    {
      Entrypoint: ["/usr/local/bin/bun"],
      Cmd: ["/core/run.js", `/plugin/${request.backend}`],
      User: "65534:65534",
      WorkingDir: "/plugin",
      OpenStdin: true,
      StdinOnce: true,
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: false,
      NetworkDisabled: true,
      HostConfig: {
        NetworkMode: "none",
        ReadonlyRootfs: true,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        PidsLimit: 32,
        Memory: 64 << 20,
        MemorySwap: 64 << 20,
        NanoCpus: 500_000_000,
        ...(s.runtime === undefined ? {} : { Runtime: s.runtime }),
      },
    },
    name,
    stop.signal,
  );

  // Frames on a non-TTY attach: 8-byte header (stream, 0, 0, 0, size as big-endian u32), then the payload.
  let frames = new Uint8Array(0);
  let text = "";
  const decoder = new TextDecoder();
  let io: { write(line: string): void; close(): void } | undefined;
  const send = (message: unknown) => io?.write(`${JSON.stringify(message)}\n`);

  const line = (raw: string) => {
    let message: { type?: unknown; id?: unknown; operation?: unknown; input?: unknown; value?: unknown };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return settle({ ok: false, error: "protocol" });
    }
    if (message.type === "done") return settle({ ok: true, value: message.value });
    if (message.type === "failed") return settle({ ok: false, error: "failed" });
    if (message.type !== "call" || typeof message.id !== "number") return settle({ ok: false, error: "protocol" });
    // Only the operation and its input are read; any other field the plugin adds is ignored.
    const call = { id: message.id, operation: message.operation, input: message.input };
    void request
      .onCall(call)
      .catch(() => ({ ok: false, error: "unavailable" }))
      .then((result) => send({ type: "result", id: call.id, result }));
  };

  const onStdout = (bytes: Uint8Array) => {
    const joined = new Uint8Array(frames.length + bytes.length);
    joined.set(frames);
    joined.set(bytes, frames.length);
    frames = joined;
    while (frames.length >= 8) {
      const size = new DataView(frames.buffer, frames.byteOffset).getUint32(4);
      if (frames.length < 8 + size) break;
      if (frames[0] === 1) text += decoder.decode(frames.subarray(8, 8 + size), { stream: true });
      frames = frames.slice(8 + size);
    }
    if (text.length > MAX_LINE) return settle({ ok: false, error: "protocol" });
    let end: number;
    while ((end = text.indexOf("\n")) >= 0) {
      const raw = text.slice(0, end);
      text = text.slice(end + 1);
      line(raw);
    }
  };

  const setup = async (): Promise<RunOutcome> => {
    const id = await container;
    if (id === null) return { ok: false, error: "unavailable" };
    io = await attach(s, id, stop.signal, onStdout, () => settle({ ok: false, error: "crashed" }));
    const started = await engine(s, `/containers/${id}/start`, { method: "POST", signal: stop.signal });
    if (started.status !== 204) return { ok: false, error: "unavailable" };
    send({ type: "invoke", input: request.input });
    return settled;
  };
  try {
    return await Promise.race([setup().catch((): RunOutcome => ({ ok: false, error: "unavailable" })), settled]);
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener("abort", cancel);
    stop.abort();
    io?.close();
    await kill(s, (await container.catch(() => null)) ?? name);
  }
}
