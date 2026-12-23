// The worker's one operation, `POST /convert`: the picture's bytes in, the WebP, its pixel size and its PDQ hashes out.
// Each job runs in two child processes with no environment: job.ts decodes the upload and converts it, then
// hash-job.ts, which can read only WebP, hashes the result. One job runs at a time and one more may wait for it; a
// request past that answers busy at once, so memory stays bounded and the caller decides whether to try again. A job is
// ended when its caller goes away. These places are for uploads: a picture that is only read (`READING`) is converted
// while there is no upload, one at a time, and gives way to the first that comes.
import type { Converted } from "./convert.ts";
import { MAX_UPLOAD_BYTES } from "./convert.ts";
import type { Hashed, HashJob } from "./hash-job.ts";
import type { Job } from "./job.ts";
import type { PdqHash } from "./pdq.ts";
import { createTurn } from "./turn.ts";
import { requestIdOf } from "@unset-sh/server-kit";

/** How long one conversion may take, its wait for its turn included, before it is given up. */
export const JOB_MS = 20_000;
/** How long its hash may take; with JOB_MS it stays under the API's 30 s IMAGE_WORKER_TIMEOUT_MS. */
export const HASH_MS = 5_000;
/**
 * How long the process may take to stop: the longest job, whose member would otherwise have to send the picture again.
 * Its container gets longer before it is killed (deploy/services/unset).
 */
export const STOP_WITHIN_MS = JOB_MS + HASH_MS + 1_000;
/**
 * Jobs taken at once: the one converting and one waiting. Only one converts: the largest takes most of the container's
 * memory, and two together were killed for it (docs/design.md#memory).
 */
const MAX_JOBS = 2;
/** The request header that marks a picture somebody reads, such as another server's avatar. */
export const READING = "picture-reading";
/** How long a picture being read may take: an avatar is small, and the next one waits for it. */
const READ_MS = 5_000;
const JOB = new URL("./job.ts", import.meta.url).pathname;
const HASH_JOB = new URL("./hash-job.ts", import.meta.url).pathname;

export type Outcome =
  | (Extract<Converted, { readonly ok: true }> & { readonly pdqs: readonly PdqHash[] })
  | Extract<Converted, { readonly ok: false }>
  | { readonly ok: false; readonly code: "failed" | "busy" };
export type RunJob = (job: Job, gone?: AbortSignal) => Promise<Outcome>;

/**
 * Runs `path` once in its own process with `message`. Resolves when that process has exited: with its answer, or with
 * undefined after a crash, a timeout, an abort of `signal` or no answer.
 */
export const runChild = <T>(
  path: string,
  message: unknown,
  {
    timeout = JOB_MS,
    stderr = "ignore",
    signal,
  }: { timeout?: number; stderr?: "ignore" | "inherit"; signal?: AbortSignal | undefined } = {},
): Promise<T | undefined> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve(undefined);
    let answered: T | undefined;
    const child = Bun.spawn([process.execPath, path], {
      env: {},
      stdio: ["ignore", "ignore", stderr],
      timeout,
      killSignal: "SIGKILL",
      serialization: "advanced",
      ipc(answer, subprocess) {
        // One still on its way when time ran out, or the caller left, comes too late.
        if (!signal?.aborted) answered ??= answer as T;
        subprocess.kill("SIGKILL");
      },
    });
    const end = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", end, { once: true });
    void child.exited.then(() => {
      signal?.removeEventListener("abort", end);
      resolve(answered);
    });
    try {
      child.send(message);
    } catch {
      // Bun throws once the channel is closed; unhandled, that would stop the server.
      end();
    }
  });

/**
 * Converts in job.ts, then hashes the WebP in hash-job.ts; a crash, a timeout or no answer from either is `failed`, and
 * a job that could not start, or ran out of time after waiting, is `busy`. Jobs made by one runner take turns.
 */
export const createRunJob = ({ turn = createTurn(), jobMs = JOB_MS, path = JOB } = {}): RunJob => {
  return async (job, gone = new AbortController().signal) => {
    const asked = performance.now();
    const deadline = AbortSignal.timeout(jobMs);
    const done = await turn(AbortSignal.any([gone, deadline]));
    if (done === undefined) return { ok: false, code: "busy" };
    try {
      const waited = performance.now() - asked > 1_000;
      const converted = await runChild<Converted>(path, job, {
        timeout: jobMs,
        signal: AbortSignal.any([gone, deadline]),
      });
      if (converted === undefined) return { ok: false, code: waited && deadline.aborted ? "busy" : "failed" };
      if (!converted.ok) return converted;
      const hashed = await runChild<Hashed>(HASH_JOB, { webp: converted.webp } satisfies HashJob, {
        timeout: HASH_MS,
        stderr: "inherit",
        signal: gone,
      });
      if (hashed === undefined || !hashed.ok) return { ok: false, code: "failed" };
      return { ...converted, pdqs: hashed.hashes };
    } catch {
      // No process could be started; the answer's status is reported.
      return { ok: false, code: "failed" };
    } finally {
      done();
    }
  };
};

export const runJob: RunJob = createRunJob();

const problem = (status: number, code: string) =>
  Response.json({ status, code }, { status, headers: { "content-type": "application/problem+json" } });

/** One line per conversion asked for: its answer, how long it took and the caller's request id. */
export type Report = (fields: { readonly status: number; readonly ms: number; readonly reqId: string }) => void;

/** The worker's fetch handler: `run` is the job runner, so tests can hold jobs open. */
export function createWorker(run: RunJob = runJob, report: Report = () => undefined, { readMs = READ_MS } = {}) {
  let uploads = 0;
  /** Ends the picture being read, when there is one. */
  let reading: AbortController | undefined;
  const convert = async (request: Request): Promise<Response> => {
    const length = Number(request.headers.get("content-length"));
    if (!Number.isInteger(length) || length <= 0) return problem(411, "length_required");
    if (length > MAX_UPLOAD_BYTES) return problem(413, "too_large");
    const isRead = request.headers.has(READING);
    if (isRead ? uploads > 0 || reading !== undefined : uploads >= MAX_JOBS) return problem(503, "busy");
    const giveWay = new AbortController();
    if (isRead) reading = giveWay;
    else {
      uploads += 1;
      reading?.abort();
    }
    try {
      const bytes = new Uint8Array(await request.arrayBuffer());
      const signal = isRead
        ? AbortSignal.any([request.signal, giveWay.signal, AbortSignal.timeout(readMs)])
        : request.signal;
      const result = await run({ bytes }, signal);
      // Nobody reads this; it is what the log line says of a caller that left.
      if (request.signal.aborted) return problem(499, "cancelled");
      if (!result.ok && giveWay.signal.aborted) return problem(503, "busy");
      if (result.ok) {
        return new Response(result.webp, {
          headers: {
            "content-type": "image/webp",
            "image-width": String(result.width),
            "image-height": String(result.height),
            "picture-pdq": result.pdqs.map(({ hash }) => hash).join(" "),
            "picture-pdq-quality": result.pdqs.map(({ quality }) => quality).join(" "),
          },
        });
      }
      if (result.code === "failed") return problem(500, "failed");
      return problem(result.code === "busy" ? 503 : 422, result.code);
    } finally {
      if (isRead) reading = undefined;
      else uploads -= 1;
    }
  };
  return {
    maxRequestBodySize: MAX_UPLOAD_BYTES,
    routes: {
      "/convert": {
        async POST(request: Request) {
          const started = performance.now();
          const answer = await convert(request);
          report({
            status: answer.status,
            ms: Math.round(performance.now() - started),
            reqId: requestIdOf(request.headers),
          });
          return answer;
        },
      },
    },
    fetch: () => problem(404, "not_found"),
  };
}
