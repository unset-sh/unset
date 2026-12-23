// A community's card tabs: the group's own page and cards (sh.unset.actor.page/self, sh.unset.card) in one of its
// spaces of type sh.unset.community, keyed by the tab's name (modules/communities/tabs.ts). Read from the host's space
// index (org.atgrp.internal.listSpaceRecords), which asks the space's policy on every call: Public is publicRead, so
// unset reads it as itself; every other tab is read with service auth the member's PDS signs, so the host alone
// decides who is in. A space nobody has written to yet is not there, and reads as an empty tab.
import type { Did } from "../../../shared/identity/index.ts";
import { CARD_COLLECTION, publicPage, type PublicRecordRead } from "../../../shared/documents/public-page.ts";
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
import { answerDeadline, LIST_RECORDS, readIndex, type SpaceIndex } from "./space-index.ts";

export const TAB_SPACE_TYPE = "sh.unset.community";
export const GET_SPACE_BLOB = "org.atgrp.internal.getSpaceBlob";
const AUTH_TTL_S = 60;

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

/** Reads a tab's page and cards, or other `collections`, from the host's space index, as whoever `index.bearer` is for. */
export async function readTab(
  index: SpaceIndex,
  group: Did,
  tab: CommunityTab["tab"],
  collections: readonly string[] = [PAGE_COLLECTION, CARD_COLLECTION],
): Promise<TabRecords> {
  const space = tabSpace(group, tab);
  const records = new Map<string, { value: unknown; cid: string }>();
  for (const collection of collections) {
    const prefix = `${space}/${group}/${collection}/`;
    const failure = await readIndex(index, { group, space, collection }, (page) => {
      for (const { uri, repo, value, cid } of page) {
        if (repo !== group || !uri.startsWith(prefix)) continue;
        const key = `${collection}/${uri.slice(prefix.length)}`;
        // Newest first, so the first one of a key wins.
        if (!records.has(key)) records.set(key, { value, cid });
      }
    });
    // After another collection was read there, the space is not one that was never made: it went meanwhile.
    if (failure === "no_space")
      return collection === collections[0]
        ? { ok: true, exists: false, records: new Map() }
        : { ok: false, failure: "failed" };
    if (failure !== undefined) return { ok: false, failure };
  }
  return { ok: true, exists: true, records };
}

export function createCommunityTabs(options: CommunityTabsOptions): NonNullable<CommunityTabsPort> {
  const hostFetch = boundAtprotoFetch(options.fetch);

  const bearer = async (tab: CommunityTab, deadline: AbortSignal): Promise<MemberResult<string>> => {
    if (tab.tab !== "public")
      return memberServiceAuth(options.pdsCall, options.did, tab.member, LIST_RECORDS, deadline);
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
    const deadline = answerDeadline();
    const [auth, stale] = await Promise.all([
      bearer(tab, deadline),
      tab.tab !== "public" ? picturesNeedSignIn(options.pdsCall, options.did, tab.member) : false,
    ]);
    if (stale) return { ok: false, failure: "scope_missing" };
    if (!auth.ok) return auth;
    const listed = await readTab({ fetch: hostFetch, url: options.url, bearer: auth.value, deadline }, group, tab.tab);
    if (!listed.ok) return listed;
    const read = (collection: string, rkey: string): Promise<PublicRecordRead> => {
      const record = listed.records.get(`${collection}/${rkey}`);
      return Promise.resolve(
        record === undefined ? { ok: false, reason: "not_found" } : { ok: true, value: record.value },
      );
    };
    const page = await publicPage(group, read);
    return page.ok ? { ok: true, value: page.cards } : { ok: false, failure: "failed" };
  };
}

/**
 * Whether `member` signed in before unset asked to read tab pictures (GET_SPACE_BLOB): their PDS signs nothing for it,
 * so a tab only roles read is answered `scope_missing` rather than drawn without its pictures.
 */
export async function picturesNeedSignIn(pdsCall: PdsCall, host: string, member: Did): Promise<boolean> {
  const auth = await memberServiceAuth(pdsCall, host, member, GET_SPACE_BLOB);
  return !auth.ok && auth.failure === "scope_missing";
}
