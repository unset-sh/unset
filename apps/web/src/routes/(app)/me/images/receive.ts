// What POST /me/images does with one picture: claims the member's one upload and a place among the process's few
// before reading a byte, reads the form within its budget, and hands the file to backend under its own deadline. The
// claim lasts while the body can be in memory. Answers are a catalog code as plain text, or the draft as JSON.
import { MAX_PICTURE_BYTES } from "#lib/image-library/picture-limit.ts";
import { AppError } from "#lib/errors/index.ts";
import type { ImageDraft, Refusal } from "#lib/server/accounts/index.ts";
import { BACKEND_MS, BODY_READ_MS, CUT_AFTER_MS, MAX_IN_FLIGHT } from "./limits.ts";
import { plainRefusal as refused } from "#lib/server/route.ts";

/** The uploads this process holds: by member, and how many in all. */
export type InFlight = { readonly members: Set<string>; size: number };
export const createInFlight = (): InFlight => ({ members: new Set(), size: 0 });

type Upload = (picture: Blob, deadline: AbortSignal) => Promise<{ ok: true; draft: ImageDraft } | Refusal>;

/** What `read` settles to, or "deadline" when it has not settled within `ms`. */
function within<T>(read: Promise<T>, ms: number): Promise<T | "deadline"> {
  const late = AbortSignal.timeout(ms);
  const waited = new Promise<"deadline">((done) => late.addEventListener("abort", () => done("deadline")));
  return Promise.race([read, waited]);
}

/** The form in `request`'s body, or null when it holds none, breaks off, or `cut` aborts, which ends the read. */
function formOf(request: Request, cut: AbortSignal): Promise<FormData | null> {
  const body = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), { signal: cut }) ?? null;
  const type = request.headers.get("content-type") ?? "";
  return new Response(body, { headers: { "content-type": type } }).formData().catch(() => null);
}

export async function receivePicture(input: {
  readonly request: Request;
  readonly did: string;
  readonly deadline: AbortSignal;
  readonly inFlight: InFlight;
  readonly upload: Upload;
  readonly bodyReadMs?: number;
  readonly cutAfterMs?: number;
  readonly backendMs?: number;
}): Promise<Response> {
  const { request, did, inFlight } = input;
  // Claimed before the body is read: a second upload from the member, or one past the process's few, holds nothing.
  if (inFlight.members.has(did)) return refused("picture.busy");
  if (inFlight.size >= MAX_IN_FLIGHT) return refused("picture.crowded");
  inFlight.members.add(did);
  inFlight.size += 1;
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    inFlight.members.delete(did);
    inFlight.size -= 1;
  };
  const cut = new AbortController();
  const read = formOf(request, cut.signal);
  const form = await within(read, input.bodyReadMs ?? BODY_READ_MS);
  if (form === "deadline") {
    // Closing the connection does not end the read (seen on Bun 1.4.5 and Node), so it is cut off. That destroys the
    // socket too, hence only once the answer is out. The claim stays until the read has settled.
    setTimeout(() => cut.abort(), input.cutAfterMs ?? CUT_AFTER_MS);
    void read.finally(release);
    return refused("http.deadline", { connection: "close" });
  }
  try {
    const picture = form?.get("picture");
    if (!(picture instanceof File) || picture.size === 0) return refused("http.bad_request");
    if (picture.size > MAX_PICTURE_BYTES) return refused("picture.too_large");
    // A member who leaves ends the call too, which frees the places backend holds for it.
    const deadline = AbortSignal.any([
      input.deadline,
      request.signal,
      AbortSignal.timeout(input.backendMs ?? BACKEND_MS),
    ]);
    const answer = await input.upload(picture, deadline).catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
    if (!answer.ok) return refused(answer.code);
    return Response.json(answer.draft, { status: 201, headers: { "cache-control": "no-store" } });
  } finally {
    release();
  }
}
