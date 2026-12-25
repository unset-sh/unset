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

/** The host lists more founders than are read in one go, or no way to the rest, so who is further down is not known. */
export class FounderListCut extends Error {
  override readonly name = "FounderListCut";
  constructor() {
    super("listFounders: too long to read to its end");
  }
}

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
  /** The founders unset's own admissions made, newest first, a page at a time. Throws when the host does not say, and after the last page read when there are more. */
  async function* admitted(): AsyncGenerator<{ readonly member: Did; readonly at: number }> {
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
        yield { member, at: Date.parse(admittedAt) };
      }
      if (page.cursor === undefined) return;
      // No way on, or back to the page just read: the rest cannot be read, which is not that there is none.
      if (typeof page.cursor !== "string" || page.cursor === "" || page.cursor === cursor) break;
      cursor = page.cursor;
    }
    throw new FounderListCut();
  }
  return {
    /**
     * Whether unset's own admission made `member` a founder. removeFounder ends anyone's status, whoever gave it, and an
     * admission is answered alike for someone who was a founder before. Throws when the host does not say.
     */
    admits: async (member: Did): Promise<boolean> => {
      for await (const founder of admitted()) if (founder.member === member) return true;
      return false;
    },
    /** Ends `member`'s founder status, which one who has none is answered the same: the host's status. */
    end: async (member: string): Promise<number> => {
      const response = await call(REMOVE_FOUNDER, "", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ did: member }),
      });
      if (!response.ok) return response.status;
      // Without the host's JSON, a 200 is a page of something in between, and nobody was ended.
      return response.json().then(
        () => response.status,
        () => 502,
      );
    },
    /**
     * Those unset's own admissions made founders before `before`, each once, by the host's clock, and whether that is all of them.
     * Throws when the host does not say.
     */
    admittedBefore: async (before: Date): Promise<{ readonly left: readonly Did[]; readonly all: boolean }> => {
      const left = new Set<Did>();
      try {
        for await (const { member, at } of admitted()) if (at < before.getTime()) left.add(member);
        return { left: [...left], all: true };
      } catch (error) {
        if (!(error instanceof FounderListCut)) throw error;
        return { left: [...left], all: false };
      }
    },
  };
}
