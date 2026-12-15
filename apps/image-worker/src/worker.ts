// The worker's one operation, `POST /convert`: the picture's bytes in, the WebP, its pixel size and its PDQ hash out.
// Each job runs in two child processes with no environment, killed after JOB_MS and HASH_MS: job.ts decodes the upload and
// converts it, then hash-job.ts, which can read only WebP, hashes the result. At most MAX_JOBS run at once, and a request
// past that answers busy at once, so memory stays bounded and the caller decides whether to try again.
import type { Converted } from "./convert.ts";
import { LONGEST_SIDE, MAX_UPLOAD_BYTES } from "./convert.ts";
import type { Hashed, HashJob } from "./hash-job.ts";
import type { Job } from "./job.ts";
import type { PdqHash } from "./pdq.ts";
import { requestIdOf } from "@unset-sh/server-kit";

/** How long one conversion may take before its process is killed. */
export const JOB_MS = 20_000;
/** How long its hash may take; with JOB_MS it stays under the API's 30 s IMAGE_WORKER_TIMEOUT_MS. */
export const HASH_MS = 5_000;
/** Conversions at once. Each holds at most one decoded picture (70 megapixels, about 280 MB as RGBA). */
const MAX_JOBS = 2;
const JOB = new URL("./job.ts", import.meta.url).pathname;
const HASH_JOB = new URL("./hash-job.ts", import.meta.url).pathname;

export type Outcome =
  | (Extract<Converted, { readonly ok: true }> & { readonly pdq: PdqHash })
  | Extract<Converted, { readonly ok: false }>
  | { readonly ok: false; readonly code: "failed" };
export type RunJob = (job: Job) => Promise<Outcome>;

/** The smallest longest side a caller may ask for in the `longest-side` header; absent means LONGEST_SIDE. */
const MIN_SIDE = 64;

/** Runs `path` once in its own process with `message`; its answer, or undefined after a crash, a timeout or no answer. */
export const runChild = <T>(
  path: string,
  message: unknown,
  { timeout = JOB_MS, stderr = "ignore" }: { timeout?: number; stderr?: "ignore" | "inherit" } = {},
): Promise<T | undefined> =>
  new Promise((resolve) => {
    // The first of the answer or the exit settles it; an exit before any answer is no answer.
    const child = Bun.spawn([process.execPath, path], {
      env: {},
      stdio: ["ignore", "ignore", stderr],
      timeout,
      killSignal: "SIGKILL",
      serialization: "advanced",
      ipc(answer, subprocess) {
        resolve(answer as T);
        subprocess.kill("SIGKILL");
      },
    });
    child.send(message);
    void child.exited.then(() => resolve(undefined));
  });

/** Converts in job.ts, then hashes the WebP in hash-job.ts; a crash, a timeout or no answer from either is `failed`. */
export const runJob: RunJob = async (job) => {
  const converted = await runChild<Converted>(JOB, job);
  if (converted === undefined) return { ok: false, code: "failed" };
  if (!converted.ok) return converted;
  const hashed = await runChild<Hashed>(HASH_JOB, { webp: converted.webp } satisfies HashJob, {
    timeout: HASH_MS,
    stderr: "inherit",
  });
  if (hashed === undefined || !hashed.ok) return { ok: false, code: "failed" };
  return { ...converted, pdq: { hash: hashed.hash, quality: hashed.quality } };
};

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
    const side = request.headers.get("longest-side");
    const longestSide = side === null ? LONGEST_SIDE : Number(side);
    if (!/^[0-9]{2,4}$/.test(side ?? "2560") || longestSide < MIN_SIDE || longestSide > LONGEST_SIDE) {
      return problem(400, "bad_side");
    }
    if (running >= MAX_JOBS) return problem(503, "busy");
    running += 1;
    try {
      const bytes = new Uint8Array(await request.arrayBuffer());
      const result = await run({ bytes, longestSide });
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
      return result.code === "failed" ? problem(500, "failed") : problem(422, result.code);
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
