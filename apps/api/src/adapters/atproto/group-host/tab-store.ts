// A community tab as its admins edit it: the CardRepo saveOwnedDocuments and readOwnedDocuments use for a member's own
// page, over the group's tab space (tabs.ts). Reads come from the host's space index as the member; writes are one
// com.atproto.space.applyWrites as the group, with a token as-group.ts gets for the member, which the host gives only
// to roles the space's policy lets write there. The first save makes the space, under tabPolicy; a space made under an
// older policy is given the current one (com.atproto.space.updateSpace) and the writes go again. Pictures are uploaded as
// the group (com.atproto.repo.uploadBlob), and the host keeps a file only while a record holds it.
import { recordCid } from "@unset-sh/lexicons";
import type { CardRepo, ListedRecord } from "../../../domains/profile/card-repo.ts";
import type { Did } from "../../../domains/identity/index.ts";
import { JOIN_FORM_COLLECTION } from "../../../domains/communities/join-form.ts";
import type { StoredFile } from "../../../domains/image/image.ts";
import { IMAGE_COLLECTION } from "../../../domains/profile/page-commit.ts";
import { CARD_COLLECTION } from "../../../domains/profile/public-page.ts";
import type { StoreFailure } from "../../../domains/profile/store.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../domains/profile/visibility.ts";
import type { CommunityTab, MemberFailure, MemberResult } from "../../../modules/communities/contracts.ts";
import type { Fetch } from "../../egress/index.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { newRecordKey, recordsOf, spaceWrite } from "../pds/space-repo.ts";
import { xrpc } from "../pds/space-client.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import type { ActAsGroup, GroupSession } from "./as-group.ts";
import { memberServiceAuth } from "./membership.ts";
import { LIST_RECORDS, readTab, TAB_SPACE_TYPE, tabSpace } from "./tabs.ts";

type Tab = CommunityTab["tab"];

/**
 * Who reads a tab and who writes it as the group: anyone or members, and admins, for the page, its cards and their
 * pictures, and on Public the join form. The
 * permission names the group itself; the host checks the admin holds what it gives (group_spaces.rs `escalates`).
 */
export const tabPolicy = (group: Did, tab: Tab) => ({
  $type: "org.atgrp.policy",
  publicRead: tab === "public",
  grants: [
    ...(tab === "members" ? [{ role: "member", read: true }] : []),
    {
      role: "admin",
      read: true,
      permissions: [
        `space:${TAB_SPACE_TYPE}?authority=${group}&skey=${tab}&collection=${PAGE_COLLECTION}` +
          `&collection=${CARD_COLLECTION}&collection=${IMAGE_COLLECTION}${tab === "public" ? `&collection=${JOIN_FORM_COLLECTION}` : ""}` +
          "&action=create&action=update&action=delete",
      ],
    },
  ],
});

export type TabStoreOptions = {
  readonly url: URL;
  /** The host's service DID. */
  readonly did: string;
  readonly pdsCall: PdsCall;
  readonly asGroup: ActAsGroup;
  /** The egress guard's libraryFetch. */
  readonly fetch: Fetch;
};

/** The tab's store for `member` to edit, or why they may not: `forbidden` unless their roles write there as the group. */
export type TabStore = (member: Did, group: Did, tab: Tab) => Promise<MemberResult<CardRepo>>;

const statusOf = (error: unknown) => {
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : 0;
};

const isStoredFile = (blob: unknown): blob is StoredFile => {
  const file = blob as Partial<StoredFile> | null;
  return (
    typeof file === "object" &&
    file !== null &&
    file.$type === "blob" &&
    typeof file.ref?.$link === "string" &&
    typeof file.mimeType === "string" &&
    typeof file.size === "number"
  );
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
    const [read, token] = await Promise.all([reading, options.asGroup(member, group, space)]);
    if (!read.ok) return read;
    if (!token.ok) return token;
    let agent: MemberResult<GroupSession> = token;
    let exists = read.exists;
    const records = read.records;
    const listed = (collection: string): ListedRecord[] =>
      [...records].flatMap(([key, { value, cid }]) =>
        key.startsWith(`${collection}/`) ? [{ rkey: key.slice(collection.length + 1), cid, value }] : [],
      );

    const repo: CardRepo = {
      // Space writes take no swap: each card's CID, read here, is what a save is checked against.
      latestCommit: async () => ({ ok: true, cid: "space" }),
      loadPage: async () => ({ ok: true, value: records.get(`${PAGE_COLLECTION}/${MAIN_PAGE}`)?.value ?? null }),
      async loadCard(_did, rkey) {
        const card = records.get(`${CARD_COLLECTION}/${rkey}`);
        return card === undefined
          ? { ok: false, failure: "not_found" }
          : { ok: true, value: card.value, cid: card.cid };
      },
      listRecords: async (_did, collection) => ({ ok: true, records: listed(collection) }),
      allocateRkey: newRecordKey,
      async uploadPicture(_did, webp) {
        if (!agent.ok) return { ok: false, failure: storeFailure(agent.failure) };
        try {
          const response = await agent.value.fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
            method: "POST",
            headers: { "content-type": "image/webp" },
            body: webp,
          });
          const answer = (await response.json().catch(() => ({}))) as { blob?: unknown; error?: unknown };
          if (response.ok && isStoredFile(answer.blob)) return { ok: true, file: answer.blob };
          // The host's own limits: 1,000 uploads a day for a group (limits.rs BLOBS), and its BLOB_UPLOAD_LIMIT.
          if (response.status === 429 || answer.error === "BlobTooLarge") return { ok: false, code: "image_limit" };
          return { ok: false, failure: response.status >= 500 ? "pds_unreachable" : "failed" };
        } catch {
          return { ok: false, failure: "pds_unreachable" };
        }
      },
      recordCid,
      async applyWrites(_did, writes) {
        if (!agent.ok) return { ok: false, failure: storeFailure(agent.failure) };
        /** A token with the writes the space's policy now gives, after the space or its policy changed. */
        const renew = async () => {
          agent = await options.asGroup(member, group, space);
          return agent;
        };
        const apply = async (session: GroupSession) => {
          const data = await xrpc(session, "com.atproto.space.applyWrites", {
            body: { space, repo: group, writes: writes.map(spaceWrite) },
          });
          const saved = recordsOf(data.results, writes);
          return saved === undefined
            ? ({ ok: false, failure: "unconfirmed" } as const)
            : ({ ok: true, records: saved } as const);
        };
        try {
          if (!exists) {
            await xrpc(agent.value, "com.atproto.space.createSpace", {
              body: { spaceType: TAB_SPACE_TYPE, skey: tab, policy: tabPolicy(group, tab) },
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
            await xrpc(agent.value, "com.atproto.space.updateSpace", {
              body: { space, policy: tabPolicy(group, tab) },
            });
            const next = await renew();
            if (!next.ok) return { ok: false, failure: storeFailure(next.failure) };
            return await apply(next.value);
          }
        } catch (error) {
          const status = statusOf(error);
          return { ok: false, failure: status > 0 && status < 500 ? "failed" : "unconfirmed" };
        }
      },
    };
    return { ok: true, value: repo };
  };
}
