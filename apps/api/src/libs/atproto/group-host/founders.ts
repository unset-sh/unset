// Who may start groups on the group host, which unset, as one of its operators, may list and end
// (org.atgrp.internal.listFounders and removeFounder; group-host v0.13.0 crates/group-host/src/founders.rs). A member is
// a founder only while a founding of theirs runs (provision.ts); what a founding left behind is ended later
// (wiring/founder-ends.ts). The host keeps the list, so unset stores nothing for it.
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import type { Fetch } from "../../egress/index.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";

const LIST_FOUNDERS = "org.atgrp.internal.listFounders";
const REMOVE_FOUNDER = "org.atgrp.internal.removeFounder";
const CALL_TIMEOUT_MS = 10_000;
const AUTH_TTL_S = 60;
const PAGE = 100;
/** Pages read in one go. Only foundings under way and what is left of others are on the list, so it is short. */
const MOST_PAGES = 10;

export type GroupFoundersOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
};

export type GroupFounders = ReturnType<typeof createGroupFounders>;

export function createGroupFounders(options: GroupFoundersOptions) {
  const hostFetch = boundAtprotoFetch(options.fetch);
  const call = async (lxm: string, query: string, init: RequestInit = {}) => {
    const token = await options.identity.signServiceJwt({ aud: options.did, lxm, ttlS: AUTH_TTL_S });
    return hostFetch(new URL(`/xrpc/${lxm}${query}`, options.url), {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  };
  return {
    /** Ends `member`'s founder status, which one who has none is answered the same: the host's status. */
    end: async (member: string): Promise<number> => {
      const response = await call(REMOVE_FOUNDER, "", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ did: member }),
      });
      return response.status;
    },
    /** Those unset's own admissions made founders before `before`, by the host's clock. Throws when the host does not say. */
    admittedBefore: async (before: Date): Promise<Did[]> => {
      const left: Did[] = [];
      let cursor: string | undefined;
      for (let read = 0; read < MOST_PAGES; read += 1) {
        const query = new URLSearchParams({ limit: String(PAGE), ...(cursor === undefined ? {} : { cursor }) });
        const response = await call(LIST_FOUNDERS, `?${query.toString()}`);
        if (!response.ok) throw new Error(`listFounders: ${String(response.status)}`);
        const page = (await response.json()) as { founders?: unknown; cursor?: unknown };
        if (!Array.isArray(page.founders)) throw new Error("listFounders: no list");
        for (const entry of page.founders as unknown[]) {
          const { did, admittedBy, admittedAt } = (entry ?? {}) as Record<string, unknown>;
          const member = typeof did === "string" ? parseDid(did) : null;
          // One the host's own operator added, or an invite code admitted, is not unset's to end.
          if (member === null || admittedBy !== options.identity.did || typeof admittedAt !== "string") continue;
          if (Date.parse(admittedAt) < before.getTime()) left.push(member);
        }
        if (typeof page.cursor !== "string" || page.cursor === cursor) return left;
        cursor = page.cursor;
      }
      return left;
    },
  };
}
