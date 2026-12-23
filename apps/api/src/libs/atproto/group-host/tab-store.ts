// A community tab as its admins edit it: the CardRepo saveOwnedDocuments and readOwnedDocuments use for a member's own
// page, over the group's tab space (tabs.ts). Reads come from the host's space index as the member; writes are one
// com.atproto.space.applyWrites as the group, with a token as-group.ts gets for the member, which the host gives only
// to roles the space's policy lets write there. The first save makes the space, under tabPolicy; a space made under an
// older policy is given the current one (com.atproto.space.updateSpace) and the writes go again. Pictures are uploaded as
// the group (com.atproto.repo.uploadBlob), and the host keeps a file only while a record holds it.
import { recordCid } from "@unset-sh/lexicons";
import type { CardRepo, ListedRecord } from "../../../shared/documents/card-repo.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { JOIN_FORM_COLLECTION } from "../../../modules/communities/join-form.ts";
import { EDITOR_ROLE, readersOf } from "../../../modules/communities/tabs.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import type { StoreFailure } from "../../../shared/store-failure.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type { CommunityTab, MemberFailure, MemberResult } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { newRecordKey, recordsOf, spaceWrite } from "../pds/space-repo.ts";
import { applyWrites, createSpace, updateSpace } from "../pds/space-client.ts";
import { memberClient } from "../pds/repo-client.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import { sessionAsking } from "../write-check.ts";
import type { ActAsGroup, GroupSession } from "./as-group.ts";
import { uploadAsGroup } from "./group-upload.ts";
import { memberServiceAuth } from "./membership.ts";
import { LIST_RECORDS, picturesNeedSignIn, readTab, TAB_SPACE_TYPE, tabSpace } from "./tabs.ts";

type Tab = CommunityTab["tab"];

/**
 * Who reads a tab and who writes it as the group: anyone on Public, else the tab's role and every role above it
 * (modules/communities/tabs.ts). The editor role writes the page, its cards and their pictures, and on Public the
 * join form. The permission names the group itself; the host checks the editor holds what it gives
 * (group_spaces.rs `escalates`).
 */
export const tabPolicy = (group: Did, tab: Tab) => {
  const collections = [
    PAGE_COLLECTION,
    CARD_COLLECTION,
    IMAGE_COLLECTION,
    ...(tab === "public" ? [JOIN_FORM_COLLECTION] : []),
  ];
  const edits =
    `space:${TAB_SPACE_TYPE}?authority=${group}&skey=${tab}` +
    collections.map((collection) => `&collection=${collection}`).join("") +
    "&action=create&action=update&action=delete";
  const readers = tab === "public" ? [EDITOR_ROLE] : readersOf(tab);
  return {
    $type: "org.atgrp.policy",
    publicRead: tab === "public",
    grants: readers.map((role) =>
      role === EDITOR_ROLE ? { role, read: true, permissions: [edits] } : { role, read: true },
    ),
  };
};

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
    const reading = memberServiceAuth(options.pdsCall, options.did, member, LIST_RECORDS).then((auth) =>
      auth.ok
        ? readTab(hostFetch, options.url, group, tab, auth.value, [PAGE_COLLECTION, CARD_COLLECTION, IMAGE_COLLECTION])
        : auth,
    );
    const [read, token, stale] = await Promise.all([
      reading,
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
    const listed = (collection: string): ListedRecord[] =>
      [...records].flatMap(([key, { value, cid }]) =>
        key.startsWith(`${collection}/`) ? [{ rkey: key.slice(collection.length + 1), cid, value }] : [],
      );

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
      listRecords: (_did, collection) => Promise.resolve({ ok: true, records: listed(collection) }),
      allocateRkey: newRecordKey,
      async uploadPicture(_did, webp) {
        if (!agent.ok) return { ok: false, failure: storeFailure(agent.failure) };
        return uploadAsGroup(inTurn(agent.value), webp);
      },
      recordCid,
      async applyWrites(_did, writes) {
        if (!agent.ok) return { ok: false, failure: storeFailure(agent.failure) };
        /** A token with the writes the space's policy now gives, after the space or its policy changed. */
        const renew = async () => {
          agent = await options.asGroup(member, group, space);
          return agent;
        };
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
            const next = await renew();
            if (!next.ok) return { ok: false, failure: storeFailure(next.failure) };
            return await apply(next.value);
          }
          try {
            return await apply(agent.value);
          } catch (error) {
            const status = statusOf(error);
            if (status !== 401 && status !== 403) throw error;
            // A space made under an older policy lets no one write what the tab now holds (pictures).
            await updateSpace(writer(agent.value), space, tabPolicy(group, tab));
            const next = await renew();
            if (!next.ok) return { ok: false, failure: storeFailure(next.failure) };
            return await apply(next.value);
          }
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
