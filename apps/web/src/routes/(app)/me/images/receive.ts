// What POST /me/images does with one picture, apart from SvelteKit: it claims the member's one upload and a place among
// the process's few before reading a byte, reads the form within its own budget, and hands the file (a Blob, not a
// copy) to backend under a deadline that starts once the body is here. Every answer is a catalog code as plain text,
// as the gate's refusals are, or the draft as JSON (upload.ts reads both).
import { json, text } from "@sveltejs/kit";
import { MAX_PICTURE_BYTES } from "#lib/card-board/upload.ts";
import { AppError, ERROR_CODES, type ErrorCode } from "#lib/errors/index.ts";
import type { ImageDraft, Refusal } from "#lib/server/accounts/index.ts";
import { BACKEND_MS, BODY_READ_MS, MAX_IN_FLIGHT } from "./limits.ts";

const refused = (code: ErrorCode): Response =>
  text(`${code}\n`, { status: ERROR_CODES[code].status, headers: { "content-type": "text/plain; charset=utf-8" } });

/** The uploads this process holds: by member, and how many in all. */
export type InFlight = { readonly members: Set<string>; size: number };
export const createInFlight = (): InFlight => ({ members: new Set(), size: 0 });

type Upload = (picture: Blob, deadline: AbortSignal) => Promise<{ ok: true; draft: ImageDraft } | Refusal>;

/** The form, or "deadline" when it did not arrive within `ms`, or null when it is no form. */
async function formWithin(request: Request, ms: number): Promise<FormData | "deadline" | null> {
  const late = AbortSignal.timeout(ms);
  const waited = new Promise<"deadline">((done) => late.addEventListener("abort", () => done("deadline")));
  return Promise.race([request.formData().catch(() => null), waited]);
}

export async function receivePicture(input: {
  readonly request: Request;
  readonly did: string;
  readonly deadline: AbortSignal;
  readonly inFlight: InFlight;
  readonly upload: Upload;
  readonly bodyReadMs?: number;
  readonly backendMs?: number;
}): Promise<Response> {
  const { request, did, inFlight } = input;
  // Claimed before the body is read: a second upload from the member, or one past the process's few, holds nothing.
  if (inFlight.members.has(did) || inFlight.size >= MAX_IN_FLIGHT) return refused("picture.busy");
  inFlight.members.add(did);
  inFlight.size += 1;
  try {
    const form = await formWithin(request, input.bodyReadMs ?? BODY_READ_MS);
    if (form === "deadline") return refused("http.deadline");
    const picture = form?.get("picture");
    if (!(picture instanceof File) || picture.size === 0) return refused("http.bad_request");
    if (picture.size > MAX_PICTURE_BYTES) return refused("picture.too_large");
    const deadline = AbortSignal.any([input.deadline, AbortSignal.timeout(input.backendMs ?? BACKEND_MS)]);
    const answer = await input.upload(picture, deadline).catch((cause: unknown) => {
      if (cause instanceof AppError) return { ok: false as const, code: cause.code };
      throw cause;
    });
    if (!answer.ok) return refused(answer.code);
    return json(answer.draft, { status: 201, headers: { "cache-control": "no-store" } });
  } finally {
    inFlight.members.delete(did);
    inFlight.size -= 1;
  }
}
