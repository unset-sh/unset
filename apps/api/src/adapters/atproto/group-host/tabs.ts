// A community's Public and Members tabs: the group's own page and cards (sh.unset.actor.page/self, sh.unset.card) in
// one of its spaces of type sh.unset.space.community, skey "public" or "members". Read from the host's space index
// (org.atgrp.internal.listSpaceRecords, group-host 0.13.0 index_api.rs), which asks the space's policy on every call:
// Public is publicRead, so unset reads it as itself; Members is read with service auth the member's PDS signs, so the
// host alone decides who is in. A space nobody has written to yet is not there, and reads as an empty tab.
import type { Did } from "../../../domains/identity/index.ts";
import { CARD_COLLECTION, publicPage, type PublicRecordRead } from "../../../domains/profile/public-page.ts";
import { PAGE_COLLECTION } from "../../../domains/profile/visibility.ts";
import type { CommunityTab, CommunityTabsPort, MemberFailure } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import { memberServiceAuth } from "./membership.ts";

export const TAB_SPACE_TYPE = "sh.unset.space.community";
export const LIST_RECORDS = "org.atgrp.internal.listSpaceRecords";
const CALL_TIMEOUT_MS = 10_000;
const AUTH_TTL_S = 60;
const PAGE = 100;
/** A page holds at most 100 cards; past this many listed, the rest are cards no page entry names. */
const MOST_PAGES = 3;

export const tabSpace = (group: Did, tab: CommunityTab["tab"]) => `at:space/${group}/${TAB_SPACE_TYPE}/${tab}`;

export type CommunityTabsOptions = {
  /** The host's public URL. */
  readonly url: URL;
  /** Its service DID. */
  readonly did: string;
  readonly identity: ServiceIdentity;
  readonly pdsCall: PdsCall;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
};

type Listed =
  | { readonly ok: true; readonly records: Map<string, unknown> }
  | { readonly ok: false; readonly failure: MemberFailure };

export function createCommunityTabs(options: CommunityTabsOptions): NonNullable<CommunityTabsPort> {
  const hostFetch = boundAtprotoFetch(options.fetch);

  /** Every record of `collection` the group itself wrote in `space`, by rkey; newest first, so the first one wins. */
  const list = async (group: Did, space: string, collection: string, bearer: string, into: Map<string, unknown>) => {
    const prefix = `${space}/${group}/${collection}/`;
    let cursor: string | undefined;
    for (let pages = 0; pages < MOST_PAGES; pages++) {
      const query = new URLSearchParams({ group, space, collection, limit: String(PAGE) });
      if (cursor !== undefined) query.set("cursor", cursor);
      const response = await hostFetch(new URL(`/xrpc/${LIST_RECORDS}?${query}`, options.url), {
        headers: { authorization: `Bearer ${bearer}` },
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: unknown;
        records?: unknown;
        cursor?: unknown;
      };
      if (!response.ok) {
        if (response.status >= 500) return "host_unreachable" as const;
        if (body.error === "NotFound") return "empty" as const;
        return body.error === "NotAuthorized" ? ("forbidden" as const) : ("failed" as const);
      }
      for (const record of Array.isArray(body.records) ? body.records : []) {
        const { uri, repo, value } = (record ?? {}) as { uri?: unknown; repo?: unknown; value?: unknown };
        if (repo !== group || typeof uri !== "string" || !uri.startsWith(prefix)) continue;
        const key = `${collection}/${uri.slice(prefix.length)}`;
        if (!into.has(key)) into.set(key, value);
      }
      if (typeof body.cursor !== "string") return "done" as const;
      cursor = body.cursor;
    }
    return "done" as const;
  };

  const bearer = async (tab: CommunityTab) =>
    tab.tab === "public"
      ? {
          ok: true as const,
          value: await options.identity.signServiceJwt({ aud: options.did, lxm: LIST_RECORDS, ttlS: AUTH_TTL_S }),
        }
      : memberServiceAuth(options.pdsCall, options.did, tab.member, LIST_RECORDS);

  const records = async (group: Did, tab: CommunityTab): Promise<Listed> => {
    const space = tabSpace(group, tab.tab);
    const found = new Map<string, unknown>();
    try {
      const auth = await bearer(tab);
      if (!auth.ok) return auth;
      for (const collection of [PAGE_COLLECTION, CARD_COLLECTION]) {
        const listed = await list(group, space, collection, auth.value, found);
        if (listed === "empty") return { ok: true, records: new Map() };
        if (listed !== "done") return { ok: false, failure: listed };
      }
    } catch {
      return { ok: false, failure: "host_unreachable" };
    }
    return { ok: true, records: found };
  };

  return async (group, tab) => {
    const listed = await records(group, tab);
    if (!listed.ok) return listed;
    const read = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
      const value = listed.records.get(`${collection}/${rkey}`);
      return value === undefined ? { ok: false, reason: "not_found" } : { ok: true, value };
    };
    const page = await publicPage(group, read);
    return page.ok ? { ok: true, value: page.cards } : { ok: false, failure: "failed" };
  };
}
