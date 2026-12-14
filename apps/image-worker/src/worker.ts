// The worker's one operation, `POST /convert`: the picture's bytes in, the WebP, its pixel size and its PDQ hash out.
// Each job runs in a child process (job.ts) with no environment, killed after JOB_MS; at most MAX_JOBS run at once, and
// a request past that answers busy at once, so memory stays bounded and the caller decides whether to try again.
import type { Converted } from "./convert.ts";
import { LONGEST_SIDE, MAX_UPLOAD_BYTES } from "./convert.ts";
import type { Job } from "./job.ts";
import { problem, PROBLEM_CONTENT_TYPE, type ProblemStatus, requestIdOf } from "@unset-sh/server-kit";

/** How long one conversion may take before its process is killed. */
const JOB_MS = 20_000;
/** Conversions at once. Each holds at most one decoded picture (70 megapixels, about 280 MB as RGBA). */
const MAX_JOBS = 2;
const JOB = new URL("./job.ts", import.meta.url).pathname;

export type Outcome = Converted | { readonly ok: false; readonly code: "failed" };
export type RunJob = (job: Job) => Promise<Outcome>;

/** The smallest longest side a caller may ask for in the `longest-side` header; absent means LONGEST_SIDE. */
const MIN_SIDE = 64;

/** Runs job.ts once for these bytes; a crash, a timeout or no answer is `failed`. */
export const runJob: RunJob = (job) =>
  new Promise((resolve) => {
    // The first of the answer or the exit settles the job; an exit before any answer is a failure.
    const child = Bun.spawn([process.execPath, JOB], {
      env: {},
      stdio: ["ignore", "ignore", "ignore"],
      timeout: JOB_MS,
      killSignal: "SIGKILL",
      serialization: "advanced",
      ipc(message, subprocess) {
        resolve(message as Converted);
        subprocess.kill("SIGKILL");
      },
    });
    child.send(job);
    void child.exited.then(() => resolve({ ok: false, code: "failed" }));
  });

const refuse = (status: ProblemStatus, code: string) =>
  Response.json(problem(status, code), { status, headers: { "content-type": PROBLEM_CONTENT_TYPE } });

/** One line per conversion asked for: its answer, how long it took and the caller's request id. */
export type Report = (fields: { readonly status: number; readonly ms: number; readonly reqId: string }) => void;

/** The worker's fetch handler: `run` is the job runner, so tests can hold jobs open. */
export function createWorker(run: RunJob = runJob, report: Report = () => undefined) {
  let running = 0;
  const convert = async (request: Request): Promise<Response> => {
    const length = Number(request.headers.get("content-length"));
    if (!Number.isInteger(length) || length <= 0) return refuse(411, "length_required");
    if (length > MAX_UPLOAD_BYTES) return refuse(413, "too_large");
    const side = request.headers.get("longest-side");
    const longestSide = side === null ? LONGEST_SIDE : Number(side);
    if (!/^[0-9]{2,4}$/.test(side ?? "2560") || longestSide < MIN_SIDE || longestSide > LONGEST_SIDE) {
      return refuse(400, "bad_side");
    }
    if (running >= MAX_JOBS) return refuse(503, "busy");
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
      return result.code === "failed" ? refuse(500, "failed") : refuse(422, result.code);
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
    fetch: () => refuse(404, "not_found"),
  };
}
