// A public record or file, read with no OAuth session. pds-call.ts remains the only place a session is restored
// (pds-call.guard.test.ts).
import { XrpcFetchError, XrpcInvalidResponseError, XrpcResponseError } from "@atproto/lex-client";
import { toJson } from "@unset-sh/lexicons";
import { com } from "@unset-sh/lexicons/atproto";
import { BodyTooLargeError } from "@unset-sh/server-kit";
import { isUnreachable, NetGuardError } from "../../egress/index.ts";
import type { Fetch } from "../../egress/library-fetch.ts";
import { NestedTooDeepError } from "../bounded-fetch.ts";
import { type DidString, publicClient } from "./repo-client.ts";
import { isRefusal, notFound } from "./pds-errors.ts";

export type PublicReadFailure = { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" };
export type PublicRecord = { readonly ok: true; readonly value: unknown; readonly cid?: string } | PublicReadFailure;
/** `unfit`: the server gave a file longer than the cap of the fetch. */
export type PublicBlob =
  { readonly ok: true; readonly bytes: Uint8Array } | (PublicReadFailure & { readonly unfit?: true });

/** An answer cut off as too long: whether it was the file asked for, or a failure, which says nothing of the file. */
function tooLong(error: unknown): "file" | "failure" | undefined {
  const cause = error instanceof XrpcFetchError ? error.cause : undefined;
  // boundFileFetch holds failures alone to a length of its own.
  if (cause instanceof BodyTooLargeError) return "failure";
  if (!(cause instanceof NetGuardError) || cause.code !== "egress.too_large") return undefined;
  return cause.status !== undefined && cause.status < 300 ? "file" : "failure";
}

/** What the guard or bounded-fetch.ts refused, so asking again changes nothing. */
const refused = (cause: unknown): boolean =>
  cause instanceof BodyTooLargeError ||
  cause instanceof NestedTooDeepError ||
  (cause instanceof NetGuardError && !isUnreachable(cause) && cause.code !== "egress.dns_no_record");

/**
 * A failed public read. Only the PDS's own word `missing` is not_found. An answer that breaks the contract, or that
 * was refused, is failed. A PDS that could not be asked, or will not answer now, is unavailable.
 */
function publicReadFailure(error: unknown, missing: "RecordNotFound" | "BlobNotFound"): PublicReadFailure {
  if (isRefusal(error, notFound(missing))) return { ok: false, reason: "not_found" };
  if (error instanceof XrpcResponseError)
    return { ok: false, reason: error.status >= 500 || error.status === 429 ? "unavailable" : "failed" };
  if (error instanceof XrpcInvalidResponseError) return { ok: false, reason: "failed" };
  return { ok: false, reason: error instanceof XrpcFetchError && refused(error.cause) ? "failed" : "unavailable" };
}

/**
 * `com.atproto.repo.getRecord` at `service` for the repo of the DID `repo`, at version `cid` when given, as the JSON the
 * PDS sent. An answer about another record is no answer. `signal` ends the request.
 */
export async function readPublicRecord(
  fetch: Fetch,
  service: URL,
  repo: string,
  collection: string,
  rkey: string,
  cid?: string,
  signal?: AbortSignal,
): Promise<PublicRecord> {
  try {
    // Client.getRecord takes no `cid`.
    const { body } = await publicClient(fetch, service).xrpc(com.atproto.repo.getRecord, {
      params: { repo, collection, rkey, ...(cid === undefined ? {} : { cid }) } as com.atproto.repo.getRecord.$Params,
      ...(signal === undefined ? {} : { signal }),
    });
    if (body.uri !== `at://${repo}/${collection}/${rkey}`) return { ok: false, reason: "failed" };
    return { ok: true, value: toJson(body.value), ...(body.cid === undefined ? {} : { cid: body.cid }) };
  } catch (error: unknown) {
    return publicReadFailure(error, "RecordNotFound");
  }
}

/** `com.atproto.sync.getLatestCommit`: what the repo of `did` is at; undefined when its PDS does not say. */
export async function readLatestCommit(
  fetch: Fetch,
  service: URL,
  did: string,
): Promise<{ readonly cid: string; readonly rev: string } | undefined> {
  try {
    const params = { did: did as DidString };
    const { cid, rev } = (await publicClient(fetch, service).xrpc(com.atproto.sync.getLatestCommit, { params })).body;
    return { cid, rev };
  } catch {
    return undefined;
  }
}

/** `com.atproto.sync.getBlob`: the file `cid` of `did`, unchecked, within the cap of `fetch`. */
export async function readPublicBlob(fetch: Fetch, service: URL, did: string, cid: string): Promise<PublicBlob> {
  try {
    const { body } = await publicClient(fetch, service).getBlob(did as DidString, cid);
    return { ok: true, bytes: body };
  } catch (error: unknown) {
    const cut = tooLong(error);
    if (cut === "file") return { ok: false, reason: "failed", unfit: true };
    if (cut === "failure") return { ok: false, reason: "unavailable" };
    return publicReadFailure(error, "BlobNotFound");
  }
}
