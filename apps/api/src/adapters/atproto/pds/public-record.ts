// A public repo record, read with no OAuth session. @atproto/api Agent is the XRPC client; this file is the
// unauthenticated caller, and pds-call.ts remains the only place a session is restored (pds-call.guard.test.ts).
// The value comes back as the JSON the PDS sent: the Agent reads a blob as a BlobRef class and a link as a CID
// (@atproto/api 0.32.7), and `lexToJson` turns them back, as repo-record.ts does.
import { Agent, lexToJson } from "@atproto/api";
import type { Fetch } from "../../egress/library-fetch.ts";
import { isXrpcError } from "./repo-record.ts";

export type PublicReadFailure = { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" };
export type PublicRecord = { readonly ok: true; readonly value: unknown; readonly cid?: string } | PublicReadFailure;

/** An unsigned Agent for `service`, on `fetch`. */
export const publicAgent = (fetch: Fetch, service: URL) =>
  new Agent({ service, fetch: Object.assign(fetch, { preconnect: () => undefined }) });

/** A failed public XRPC call: the named error is not_found, a 5xx or a transport failure unavailable, any other failed. */
export function publicReadFailure(error: unknown, notFound: string): PublicReadFailure {
  if (isXrpcError(error, notFound)) return { ok: false, reason: "not_found" };
  const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  if (typeof status === "number" && status >= 500) return { ok: false, reason: "unavailable" };
  if (typeof status === "number") return { ok: false, reason: "failed" };
  return { ok: false, reason: "unavailable" };
}

/**
 * `com.atproto.repo.getRecord` at `service` for `repo`, at version `cid` when given. RecordNotFound is not_found; a
 * transport failure is unavailable.
 */
export async function readPublicRecord(
  fetch: Fetch,
  service: URL,
  repo: string,
  collection: string,
  rkey: string,
  cid?: string,
): Promise<PublicRecord> {
  try {
    const { data } = await publicAgent(fetch, service).com.atproto.repo.getRecord({
      repo,
      collection,
      rkey,
      ...(cid === undefined ? {} : { cid }),
    });
    return { ok: true, value: lexToJson(data.value), ...(data.cid === undefined ? {} : { cid: data.cid }) };
  } catch (error: unknown) {
    return publicReadFailure(error, "RecordNotFound");
  }
}
