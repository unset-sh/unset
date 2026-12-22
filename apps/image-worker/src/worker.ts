// The worker's one operation, `POST /convert`: the picture's bytes in, the WebP, its pixel size and its PDQ hash out.
// Each job runs in two child processes with no environment, killed after JOB_MS and HASH_MS: job.ts decodes the upload and
// converts it, then hash-job.ts, which can read only WebP, hashes the result. At most MAX_JOBS are taken at once, and a
// request past that answers busy at once, so memory stays bounded and the caller decides whether to try again. A job
// whose picture is heavy waits until it can run alone.
import type { Converted } from "./convert.ts";
import { MAX_UPLOAD_BYTES } from "./convert.ts";
import type { Hashed, HashJob } from "./hash-job.ts";
import type { Job } from "./job.ts";
import type { PdqHash } from "./pdq.ts";
import { createPlaces } from "./places.ts";
import { requestIdOf } from "@unset-sh/server-kit";

/** How long one conversion may take before its process is killed. */
export const JOB_MS = 20_000;
/** How long its hash may take; with JOB_MS it stays under the API's 30 s IMAGE_WORKER_TIMEOUT_MS. */
export const HASH_MS = 5_000;
/**
 * Conversions taken at once. One job's memory runs from about 115 MB (a baseline 70 megapixel JPEG) to 775 MB (an AVIF
 * at its pixel limit), so a heavy one takes both places (docs/design.md).
 */
const MAX_JOBS = 2;
const JOB = new URL("./job.ts", import.meta.url).pathname;
const HASH_JOB = new URL("./hash-job.ts", import.meta.url).pathname;

export type Outcome =
  | (Extract<Converted, { readonly ok: true }> & { readonly pdq: PdqHash })
  | Extract<Converted, { readonly ok: false }>
  | { readonly ok: false; readonly code: "failed" | "busy" };
export type RunJob = (job: Job) => Promise<Outcome>;

/**
 * Runs `path` once in its own process with `message`; its answer, or undefined after a crash, a timeout or no answer.
 * A child that asks for places is told to go on once `admit` has them, and holds them until it has exited.
 */
export const runChild = <T>(
  path: string,
  message: unknown,
  {
    timeout = JOB_MS,
    stderr = "ignore",
    admit,
  }: { timeout?: number; stderr?: "ignore" | "inherit"; admit?: (places: number) => Promise<() => void> } = {},
): Promise<T | undefined> =>
  new Promise((resolve) => {
    // The first of the answer or the exit settles it; an exit before any answer is no answer.
    let asked = false;
    const child = Bun.spawn([process.execPath, path], {
      env: {},
      stdio: ["ignore", "ignore", stderr],
      timeout,
      killSignal: "SIGKILL",
      serialization: "advanced",
      ipc(answer, subprocess) {
        const { places } = (answer ?? {}) as { places?: unknown };
        if (places !== undefined) {
          // Asked once, for one or two: a child that says anything else cannot hold up the others.
          if (asked) return;
          asked = true;
          void admit?.(places === 1 ? 1 : MAX_JOBS).then((giveBack) => {
            void subprocess.exited.then(giveBack);
            if (subprocess.exitCode === null && subprocess.signalCode === null) subprocess.send("go");
          });
          return;
        }
        resolve(answer as T);
        subprocess.kill("SIGKILL");
      },
    });
    child.send(message);
    void child.exited.then(() => resolve(undefined));
  });

/**
 * Converts in job.ts, then hashes the WebP in hash-job.ts; a crash, a timeout or no answer from either is `failed`.
 * Jobs made by one runner share `take`, the places they decode in.
 */
export const createRunJob =
  ({ take = createPlaces(MAX_JOBS), jobMs = JOB_MS } = {}): RunJob =>
  async (job) => {
    let waiting = false;
    const converted = await runChild<Converted>(JOB, job, {
      timeout: jobMs,
      admit: async (places) => {
        waiting = true;
        const giveBack = await take(places);
        waiting = false;
        return giveBack;
      },
    });
    // A job whose time ran out before it could start was not tried: the caller may try again.
    if (converted === undefined) return { ok: false, code: waiting ? "busy" : "failed" };
    if (!converted.ok) return converted;
    const hashed = await runChild<Hashed>(HASH_JOB, { webp: converted.webp } satisfies HashJob, {
      timeout: HASH_MS,
      stderr: "inherit",
    });
    if (hashed === undefined || !hashed.ok) return { ok: false, code: "failed" };
    return { ...converted, pdq: { hash: hashed.hash, quality: hashed.quality } };
  };

export const runJob: RunJob = createRunJob();

const problem = (status: number, code: string) =>
  Response.json({ status, code }, { status, headers: { "content-type": "application/problem+json" } });

/** One line per conversion asked for: its answer, how long it took and the caller's request id. */
export type Report = (fields: { readonly status: number; readonly ms: number; readonly reqId: string }) => void;

/** The worker's fetch handler: `run` is the job runner, so tests can hold jobs open. */
export function createWorker(run: RunJob = runJob, report: Report = () => undefined) {
  let running = 0;
  const convert = async (request: Request): Promise<Response> => {
    const length = Number(request.headers.get("content-length"));
    if (!Number.isInteger(length) || length <= 0) return problem(411, "length_required");
    if (length > MAX_UPLOAD_BYTES) return problem(413, "too_large");
    if (running >= MAX_JOBS) return problem(503, "busy");
    running += 1;
    try {
      const bytes = new Uint8Array(await request.arrayBuffer());
      const result = await run({ bytes });
      if (result.ok) {
        return new Response(result.webp, {
          headers: {
            "content-type": "image/webp",
            "image-width": String(result.width),
            "image-height": String(result.height),
            "picture-pdq": result.pdq.hash,
            "picture-pdq-quality": String(result.pdq.quality),
          },
        });
      }
      if (result.code === "failed") return problem(500, "failed");
      return problem(result.code === "busy" ? 503 : 422, result.code);
    } finally {
      running -= 1;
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
