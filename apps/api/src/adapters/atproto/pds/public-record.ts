// A public repo record, read with no OAuth session. @atproto/api Agent is the XRPC client; this file is the
// unauthenticated caller, and pds-call.ts remains the only place a session is restored (pds-call.guard.test.ts).
import { Agent } from "@atproto/api";
import type { Fetch } from "../../egress/library-fetch.ts";
import { isXrpcError } from "./repo-record.ts";

export type PublicRecord =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" };

/** `com.atproto.repo.getRecord` at `service` for `repo`. RecordNotFound is not_found; a transport failure is unavailable. */
export async function readPublicRecord(
  fetch: Fetch,
  service: URL,
  repo: string,
  collection: string,
  rkey: string,
): Promise<PublicRecord> {
  const agent = new Agent({
    service,
    fetch: Object.assign(fetch, { preconnect: () => undefined }),
  });
  try {
    const { data } = await agent.com.atproto.repo.getRecord({ repo, collection, rkey });
    return { ok: true, value: data.value };
  } catch (error: unknown) {
    if (isXrpcError(error, "RecordNotFound")) return { ok: false, reason: "not_found" };
    const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
    if (typeof status === "number" && status >= 500) return { ok: false, reason: "unavailable" };
    if (typeof status === "number") return { ok: false, reason: "failed" };
    return { ok: false, reason: "unavailable" };
  }
}
