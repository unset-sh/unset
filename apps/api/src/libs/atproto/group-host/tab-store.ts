// A community tab as its admins edit it: the CardRepo saveOwnedDocuments and readOwnedDocuments use for a member's own
// page, over the group's tab space (tabs.ts). Reads come from the host's space index as the member; writes are one
// com.atproto.space.applyWrites as the group, with a token as-group.ts gets for the member, which the host gives only
// to roles the space's policy lets write there. The first save makes the space, under tabPolicy; a save the policy refuses is
// refused, and the policy stays as it is (tab-policy.ts). Pictures are uploaded as the group (com.atproto.repo.uploadBlob),
// and the host keeps a file only while a record holds it.
import { recordCid } from "@unset-sh/lexicons";
import type { CardRepo, ListedRecord } from "../../../shared/documents/card-repo.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import type { StoreFailure } from "../../../shared/store-failure.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type { CommunityTab, MemberFailure, MemberResult } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { newRecordKey, recordsOf, spaceWrite } from "../pds/space-repo.ts";
import { applyWrites, createSpace } from "../pds/space-client.ts";
import { memberClient } from "../pds/repo-client.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import { sessionAsking } from "../write-check.ts";
import type { ActAsGroup, GroupSession } from "./as-group.ts";
import { uploadAsGroup } from "./group-upload.ts";
import { memberServiceAuth } from "./membership.ts";
import { tabPolicy } from "./tab-policy.ts";
import { answerDeadline, LIST_RECORDS } from "./space-index.ts";
import { picturesNeedSignIn, readTab, TAB_SPACE_TYPE, tabSpace } from "./tabs.ts";

type Tab = CommunityTab["tab"];

export type TabStoreOptions = {
  readonly url: URL;
  /** The host's service DID. */
  readonly did: string;
  readonly pdsCall: PdsCall;
  readonly asGroup: ActAsGroup;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
  /** Whether the tab's turn is held at this moment (shared/documents/page-lease.ts): asked as each write leaves for the host. */
  readonly stillHeld: () => Promise<boolean>;
};

/** The tab's store for `member` to edit, or why they may not: `forbidden` unless their roles write there as the group. */
export type TabStore = (member: Did, group: Did, tab: Tab) => Promise<MemberResult<CardRepo>>;

const statusOf = (error: unknown) => {
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : 0;
};

const storeFailure = (failure: MemberFailure): StoreFailure => {
  switch (failure) {
    case "host_unreachable":
      return "pds_unreachable";
    case "session_ended":
    case "scope_missing":
      return failure;
    default:
      return "failed";
  }
};

export function createTabStore(options: TabStoreOptions): TabStore {
  const hostFetch = boundAtprotoFetch(options.fetch);
  return async (member, group, tab) => {
    const space = tabSpace(group, tab);
    // Reading the tab and getting the group's token are independent; together they halve the wait to open the editor.
    const deadline = answerDeadline();
    const readAs = async (until: AbortSignal, collections?: readonly string[]) => {
      const auth = await memberServiceAuth(options.pdsCall, options.did, member, LIST_RECORDS, until);
      if (!auth.ok) return auth;
      return readTab(
        { fetch: hostFetch, url: options.url, bearer: auth.value, deadline: until },
        group,
        tab,
        collections,
      );
    };
    const [read, token, stale] = await Promise.all([
      readAs(deadline),
      options.asGroup(member, group, space),
      tab !== "public" ? picturesNeedSignIn(options.pdsCall, options.did, member) : false,
    ]);
    if (stale) return { ok: false, failure: "scope_missing" };
    if (!read.ok) return read;
    if (!token.ok) return token;
    let agent: MemberResult<GroupSession> = token;
    let exists = read.exists;
    const records = read.records;
    /** A commit got no clear answer, so `records`, read before it, no longer says which cards are not there. */
    let unclear = false;
    const listed = (collection: string, from = records): ListedRecord[] =>
      [...from].flatMap(([key, { value, cid }]) =>
        key.startsWith(`${collection}/`) ? [{ rkey: key.slice(collection.length + 1), cid, value }] : [],
      );

    let pictures: ReturnType<CardRepo["listRecords"]> | undefined;
    /**
     * The tab's picture records, asked for by the first who needs them, with a signature of their own: the uploads before
     * may have taken longer than the first one holds.
     */
    const readPictures = async (): ReturnType<CardRepo["listRecords"]> => {
      if (!read.exists) return { ok: true, records: [] };
      const images = await readAs(answerDeadline(), [IMAGE_COLLECTION]);
      if (!images.ok) return { ok: false, failure: storeFailure(images.failure) };
      // The space was there when the cards were read.
      if (!images.exists) return { ok: false, failure: "failed" };
      return { ok: true, records: listed(IMAGE_COLLECTION, images.records) };
    };

    /** A write was stopped, unsent, because the turn is another save's now. */
    let turnLost = false;
    /** `session` for this turn's writes. One save sends several, with waits between them in which the turn can go. */
    const inTurn = (session: GroupSession) =>
      sessionAsking(session, async () => {
        if (await options.stillHeld()) return;
        turnLost = true;
        throw new Error("the tab's turn is lost");
      });

    const repo: CardRepo = {
      // Space writes take no swap: each card's CID, read here, is what a save is checked against.
      latestCommit: () => Promise.resolve({ ok: true, cid: "space" }),
      loadPage: () =>
        Promise.resolve({ ok: true, value: records.get(`${PAGE_COLLECTION}/${MAIN_PAGE}`)?.value ?? null }),
      loadCard(_did, rkey) {
        const card = records.get(`${CARD_COLLECTION}/${rkey}`);
        return Promise.resolve(
          card === undefined
            ? { ok: false, failure: unclear ? "failed" : "not_found" }
            : { ok: true, value: card.value, cid: card.cid },
        );
      },
      listRecords: (_did, collection) =>
        collection === IMAGE_COLLECTION
          ? (pictures ??= readPictures())
          : Promise.resolve({ ok: true, records: listed(collection) }),
      allocateRkey: newRecordKey,
      async uploadPicture(_did, webp) {
        if (!agent.ok) return { ok: false, failure: storeFailure(agent.failure) };
        return uploadAsGroup(inTurn(agent.value), group, webp);
      },
      recordCid,
      async applyWrites(_did, writes) {
        if (!agent.ok) return { ok: false, failure: storeFailure(agent.failure) };
        const writer = (session: GroupSession) => memberClient(inTurn(session), group);
        const apply = async (session: GroupSession) => {
          const saved = recordsOf(await applyWrites(writer(session), space, writes.map(spaceWrite)), writes);
          unclear = saved === undefined;
          return saved === undefined
            ? ({ ok: false, failure: "unconfirmed" } as const)
            : ({ ok: true, records: saved } as const);
        };
        try {
          if (!exists) {
            await createSpace(writer(agent.value), {
              spaceType: TAB_SPACE_TYPE,
              skey: tab,
              policy: tabPolicy(group, tab),
            });
            exists = true;
            // The token that made the space holds no writes in it; the next one holds the policy's.
            agent = await options.asGroup(member, group, space);
            if (!agent.ok) return { ok: false, failure: storeFailure(agent.failure) };
          }
          return await apply(agent.value);
        } catch (error) {
          // Every write before this one was refused or made no card, so nothing of the save is there.
          if (turnLost) return { ok: false, failure: "pds_unreachable" };
          const status = statusOf(error);
          unclear = status === 0 || status >= 500;
          return { ok: false, failure: unclear ? "unconfirmed" : "failed" };
        }
      },
    };
    return { ok: true, value: repo };
  };
}
