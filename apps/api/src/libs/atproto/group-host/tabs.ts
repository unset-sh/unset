// A community's card tabs: the group's own page and cards (sh.unset.actor.page/self, sh.unset.card) in one of its
// spaces of type sh.unset.community, keyed by the tab's name (modules/communities/tabs.ts). Read from the host's space
// index (org.atgrp.internal.listSpaceRecords), which asks the space's policy on every call: Public is publicRead, so
// unset reads it as itself; every other tab is read with service auth the member's PDS signs, so the host alone
// decides who is in. A space nobody has written to yet is not there, and reads as an empty tab.
import type { Did } from "../../../shared/identity/index.ts";
import {
  CARD_COLLECTION,
  forEveryone,
  type PublicCard,
  publicPage,
  type PublicRecordRead,
} from "../../../shared/documents/public-page.ts";
import { PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type {
  CommunityTab,
  CommunityTabsPort,
  MemberFailure,
  MemberResult,
} from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import { memberServiceAuth } from "./membership.ts";

export const TAB_SPACE_TYPE = "sh.unset.community";
export const LIST_RECORDS = "org.atgrp.internal.listSpaceRecords";
export const GET_SPACE_BLOB = "org.atgrp.internal.getSpaceBlob";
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

/** A tab's records the group itself wrote, by `<collection>/<rkey>`; `exists` is false for a space never made. */
export type TabRecords =
  | {
      readonly ok: true;
      readonly exists: boolean;
      readonly records: ReadonlyMap<string, { readonly value: unknown; readonly cid: string }>;
    }
  | { readonly ok: false; readonly failure: MemberFailure };

/** Reads a tab's page and cards, or other `collections`, from the host's space index, as whoever `bearer` is service auth for. */
export async function readTab(
  hostFetch: Fetch,
  url: URL,
  group: Did,
  tab: CommunityTab["tab"],
  bearer: string,
  collections: readonly string[] = [PAGE_COLLECTION, CARD_COLLECTION],
): Promise<TabRecords> {
  const space = tabSpace(group, tab);
  const records = new Map<string, { value: unknown; cid: string }>();
  /** Every record of `collection` in the space, newest first, so the first one of a key wins. */
  const list = async (collection: string) => {
    const prefix = `${space}/${group}/${collection}/`;
    let cursor: string | undefined;
    for (let pages = 0; pages < MOST_PAGES; pages++) {
      const query = new URLSearchParams({ group, space, collection, limit: String(PAGE) });
      if (cursor !== undefined) query.set("cursor", cursor);
      const response = await hostFetch(new URL(`/xrpc/${LIST_RECORDS}?${query.toString()}`, url), {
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
        const { uri, repo, value, cid } = (record ?? {}) as {
          uri?: unknown;
          repo?: unknown;
          value?: unknown;
          cid?: unknown;
        };
        if (repo !== group || typeof uri !== "string" || !uri.startsWith(prefix) || typeof cid !== "string") continue;
        const key = `${collection}/${uri.slice(prefix.length)}`;
        if (!records.has(key)) records.set(key, { value, cid });
      }
      if (typeof body.cursor !== "string") return "done" as const;
      cursor = body.cursor;
    }
    return "done" as const;
  };
  try {
    for (const collection of collections) {
      const listed = await list(collection);
      if (listed === "empty") return { ok: true, exists: false, records: new Map() };
      if (listed !== "done") return { ok: false, failure: listed };
    }
  } catch {
    return { ok: false, failure: "host_unreachable" };
  }
  return { ok: true, exists: true, records };
}

export function createCommunityTabs(options: CommunityTabsOptions): NonNullable<CommunityTabsPort> {
  const hostFetch = boundAtprotoFetch(options.fetch);

  const bearer = async (tab: CommunityTab): Promise<MemberResult<string>> => {
    if (tab.tab !== "public") return memberServiceAuth(options.pdsCall, options.did, tab.member, LIST_RECORDS);
    try {
      return {
        ok: true,
        value: await options.identity.signServiceJwt({ aud: options.did, lxm: LIST_RECORDS, ttlS: AUTH_TTL_S }),
      };
    } catch {
      return { ok: false, failure: "failed" };
    }
  };

  return async (group, tab) => {
    const [auth, stale] = await Promise.all([
      bearer(tab),
      tab.tab !== "public" ? picturesNeedSignIn(options.pdsCall, options.did, tab.member) : false,
    ]);
    if (stale) return { ok: false, failure: "scope_missing" };
    if (!auth.ok) return auth;
    const listed = await readTab(hostFetch, options.url, group, tab.tab, auth.value);
    if (!listed.ok) return listed;
    const cards = await cardsShown(group, listed.records);
    return cards === undefined ? { ok: false, failure: "failed" } : { ok: true, value: cards };
  };
}

/**
 * The cards of a tab its readers are shown, from its page and card `records`. The tab is the audience, and unset's
 * editor names no level in one. Another app may: a card or page it keeps for fewer people, or at a level this version
 * does not know, is shown to nobody but in the admins' editor. Undefined when the page cannot be made out.
 */
export async function cardsShown(
  group: Did,
  records: Extract<TabRecords, { ok: true }>["records"],
): Promise<readonly PublicCard[] | undefined> {
  const read = (collection: string, rkey: string): Promise<PublicRecordRead> => {
    const record = records.get(`${collection}/${rkey}`);
    return Promise.resolve(
      record === undefined ? { ok: false, reason: "not_found" } : { ok: true, value: record.value },
    );
  };
  const page = await publicPage(group, read, forEveryone);
  if (!page.ok) return undefined;
  return page.visibility === "public" ? page.cards : [];
}

/**
 * Whether `member` signed in before unset asked to read tab pictures (GET_SPACE_BLOB): their PDS signs nothing for it,
 * so a tab only roles read is answered `scope_missing` rather than drawn without its pictures.
 */
export async function picturesNeedSignIn(pdsCall: PdsCall, host: string, member: Did): Promise<boolean> {
  const auth = await memberServiceAuth(pdsCall, host, member, GET_SPACE_BLOB);
  return !auth.ok && auth.failure === "scope_missing";
}
