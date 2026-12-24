// What POST /me/images does with one picture: takes the member's one place among the process's few (upload-places.ts)
// before reading a byte, reads the form within its budget, and hands the file to backend under its own deadline. The
// place is held while the body can be in memory. Answers are a catalog code as plain text, or the draft as JSON.
import { MAX_PICTURE_BYTES } from "#lib/image-library/picture-limit.ts";
import { AppError } from "#lib/errors/index.ts";
import type { ImageDraft, Refusal } from "#lib/server/accounts/index.ts";
import { BACKEND_MS, BODY_READ_MS, CUT_AFTER_MS } from "./limits.ts";
import type { UploadPlaces } from "./upload-places.ts";
import { plainRefusal as refused } from "#lib/server/route.ts";

type Upload = (picture: Blob, deadline: AbortSignal) => Promise<{ ok: true; draft: ImageDraft } | Refusal>;

/** What `read` settles to, or "deadline" when it has not settled within `ms`. */
function within<T>(read: Promise<T>, ms: number): Promise<T | "deadline"> {
  const late = AbortSignal.timeout(ms);
  const waited = new Promise<"deadline">((done) => late.addEventListener("abort", () => done("deadline")));
  return Promise.race([read, waited]);
}

/**
 * The form in `request`'s body, or null when it holds none, breaks off, or `cut` aborts, which ends the read. `arrived`
 * hears of each part's size.
 */
function formOf(request: Request, cut: AbortSignal, arrived: (bytes: number) => void): Promise<FormData | null> {
  const counting = new TransformStream<Uint8Array, Uint8Array>({
    transform(part, out) {
      arrived(part.byteLength);
      out.enqueue(part);
    },
  });
  const body = request.body?.pipeThrough(counting, { signal: cut }) ?? null;
  const type = request.headers.get("content-type") ?? "";
  return new Response(body, { headers: { "content-type": type } }).formData().catch(() => null);
}

export async function receivePicture(input: {
  readonly request: Request;
  readonly did: string;
  readonly deadline: AbortSignal;
  readonly places: UploadPlaces;
  readonly upload: Upload;
  readonly bodyReadMs?: number;
  readonly cutAfterMs?: number;
  readonly backendMs?: number;
}): Promise<Response> {
  const { request } = input;
  // Taken before the body is read: a second upload from the member, or one still in line, holds nothing.
  const place = await input.places.take(input.did, request.signal);
  if (place === "busy") return refused("picture.busy");
  if (place === "crowded") return refused("picture.crowded");
  const cut = new AbortController();
  const read = formOf(request, cut.signal, (bytes) => place.arrived(bytes));
  const form = await Promise.race([within(read, input.bodyReadMs ?? BODY_READ_MS), place.tooSlow]);
  if (form === "deadline" || form === "too_slow") {
    // Closing the connection does not end the read (seen on Bun 1.4.5 and Node), so it is cut off. That destroys the
    // socket too, hence only once the answer is out. The place stays taken until the read has settled.
    setTimeout(() => cut.abort(), input.cutAfterMs ?? CUT_AFTER_MS);
    place.leaving();
    void read.finally(() => place.release());
    return refused(form === "deadline" ? "http.deadline" : "picture.too_slow", { connection: "close" });
  }
  place.whole();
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
    place.release();
  }
}
