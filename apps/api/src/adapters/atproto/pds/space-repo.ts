// The member's private cards: the same CardRepo the save and the owner's read use for their public repo, over their
// personal space instead (atproto permissioned spaces, @atproto/pds 0.6.0 com.atproto.space.*, spike 2026-12-02).
// The space is `sh.unset.space.private` with the personal policy, so only the member's own grant reads or writes it,
// and it is created on the first write. @atproto/api 0.32.7 has no space methods, so the calls go through the agent's
// own fetch handler (its OAuth session and DPoP), and a failure is thrown in the shape pds-errors.ts reads.
import { TID } from "@atproto/common-web";
import type { Agent } from "@atproto/api";
import { blobCid, bytesMatchCid, fromJson, recordCid, sh } from "@unset-sh/lexicons";
import { isRecordFile, parseImageRecord } from "../../../domains/image/image.ts";
import { IMAGE_COLLECTION } from "../../../domains/profile/page-commit.ts";
import { type CardLoad, type CardRepo, type ListedRecord, MAX_LISTED } from "../../../domains/profile/card-repo.ts";
import type { DocumentWrite } from "../../../domains/profile/page-commit.ts";
import {
  CARD_COLLECTION,
  type CardRef,
  type PublicCard,
  publicPage,
  type PublicRecordRead,
} from "../../../domains/profile/public-page.ts";
import type { StoreFailure } from "../../../domains/profile/store.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../domains/profile/visibility.ts";
import { INBOX, spaceOf } from "../../../domains/graph/graph.ts";
import type { Did } from "../../../domains/identity/index.ts";
import { createWebpUpload } from "./blob-upload.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";
import { isXrpcError, type PdsCall } from "./repo-record.ts";
import { opFailure } from "./pds-errors.ts";
import { KEY_COPY_READ } from "../../egress/library-fetch.ts";
import { allowsKeyCopy, PRIVATE_SPACE } from "../oauth/scopes.ts";

type Json = Record<string, unknown>;

/** One XRPC call through the agent's session. A refusal throws with `status`, `error` and `headers`, as XRPCError does. */
async function xrpc(agent: Agent, nsid: string, input: { readonly query: Json } | { readonly body: Json }) {
  const path =
    "query" in input
      ? `/xrpc/${nsid}?${new URLSearchParams(Object.entries(input.query).map(([k, v]): [string, string] => [k, String(v)]))}`
      : `/xrpc/${nsid}`;
  const response = await agent.fetchHandler(
    path,
    "query" in input
      ? { method: "GET" }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input.body) },
  );
  const json = (await response.json().catch(() => ({}))) as Json;
  if (response.ok) return json;
  const error = typeof json.error === "string" ? json.error : "";
  throw Object.assign(new Error(typeof json.message === "string" ? json.message : nsid), {
    name: error === "" ? "Error" : error,
    error,
    status: response.status,
    headers: response.headers,
  });
}

/** The member's spaces: the private one is personal; the others are member lists the member keeps. */
/** A new record key (a TID), for writers outside this file that name their own records. */
export const newRecordKey = (): string => TID.nextStr();

export const SPACE_POLICIES = {
  [PRIVATE_SPACE]: { $type: "com.atproto.personalspace.policy" },
  // Anyone signed in may leave a request or a notice; only the member reads them.
  "sh.unset.space.inbox": { $type: "com.atproto.memberspace.policy", publicWrite: true },
  "sh.unset.space.followers": { $type: "com.atproto.memberspace.policy" },
  "sh.unset.space.friends": { $type: "com.atproto.memberspace.policy" },
  "sh.unset.space.chosen": { $type: "com.atproto.memberspace.policy" },
} as const;
export type SpaceType = keyof typeof SPACE_POLICIES;

/**
 * The member's space of `type`, or undefined when they have none yet. An OAuth grant lists only the spaces it names, so
 * the query names the type and the authority (@atproto/pds 0.6.0 listSpaces: an unfiltered listing needs a wildcard).
 */
async function findSpace(agent: Agent, did: Did, type: SpaceType = PRIVATE_SPACE): Promise<string | undefined> {
  const listed = await xrpc(agent, "com.atproto.space.listSpaces", {
    query: { spaceType: type, spaceDid: did },
  });
  const spaces = Array.isArray(listed.spaces) ? (listed.spaces as { space?: unknown }[]) : [];
  const found = spaces.map((entry) => entry.space).find((space) => typeof space === "string");
  return typeof found === "string" ? found : undefined;
}

async function ensureSpace(agent: Agent, did: Did, type: SpaceType = PRIVATE_SPACE): Promise<string> {
  const found = await findSpace(agent, did, type);
  if (found !== undefined) return found;
  const created = await xrpc(agent, "com.atproto.space.createSpace", {
    body: {
      spaceType: type,
      ...(type === PRIVATE_SPACE ? {} : { skey: "self" }),
      policy: SPACE_POLICIES[type],
    },
  });
  if (typeof created.space !== "string") throw new Error("createSpace answered no space");
  return created.space;
}

function context(ms = 15_000): PdsContext {
  return { memo: new Map(), deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms };
}

function failureOf(result: Exclude<PdsResult<unknown>, { kind: "ok" }>): StoreFailure {
  switch (result.kind) {
    case "transient":
      return "pds_unreachable";
    case "auth_dead":
      return "session_ended";
    case "scope_missing":
      return "scope_missing";
    case "rejected":
      return "failed";
  }
}

const isNotFound = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  ["RecordNotFound", "RepoNotFound"].includes(String((error as Json).error));

/** One record of the member's own repo in their space, or null when it, or the space, is not there. */
async function getRecord(agent: Agent, did: Did, collection: string, rkey: string, type: SpaceType = PRIVATE_SPACE) {
  const space = await findSpace(agent, did, type);
  if (space === undefined) return null;
  try {
    const data = await xrpc(agent, "com.atproto.space.getRecord", { query: { space, repo: did, collection, rkey } });
    return { value: data.value, cid: typeof data.cid === "string" ? data.cid : null };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export function createSpaceCardRepo(pdsCall: PdsCall, type: SpaceType = PRIVATE_SPACE): CardRepo {
  const call = <T>(did: Did, op: (agent: Agent) => Promise<T>, idempotent: boolean) =>
    pdsCall(context(), did, op, { idempotent });
  return {
    // A space commit has a rev but takes no swap (com.atproto.space.applyWrites has no swapCommit), so the rev read
    // here is checked again just before the write. shortcut: a write landing between that check and ours is not seen;
    // upgrade when the space API takes a swap.
    async latestCommit(did) {
      const result = await call(
        did,
        async (agent) => {
          const space = await findSpace(agent, did, type);
          if (space === undefined) return "none";
          try {
            const data = await xrpc(agent, "com.atproto.space.getLatestCommit", { query: { space, repo: did } });
            const rev = (data.commit as Json | undefined)?.rev;
            return typeof rev === "string" ? rev : "none";
          } catch (error) {
            if (isNotFound(error)) return "none";
            throw error;
          }
        },
        true,
      );
      return result.kind === "ok" ? { ok: true, cid: result.value } : { ok: false, failure: failureOf(result) };
    },
    async loadPage(did) {
      const result = await call(did, (agent) => getRecord(agent, did, PAGE_COLLECTION, MAIN_PAGE, type), true);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value === null ? null : result.value.value };
    },
    async loadCard(did, rkey): Promise<CardLoad> {
      const result = await call(did, (agent) => getRecord(agent, did, CARD_COLLECTION, rkey, type), true);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value === null) return { ok: false, failure: "not_found" };
      return { ok: true, value: result.value.value, cid: result.value.cid };
    },
    async listRecords(did, collection) {
      const result = await call(
        did,
        async (agent) => {
          const space = await findSpace(agent, did, type);
          const records: ListedRecord[] = [];
          if (space === undefined) return records;
          let cursor: string | undefined;
          do {
            const data = await xrpc(agent, "com.atproto.space.listRecords", {
              query: { space, repo: did, collection, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
            });
            const listed = Array.isArray(data.records) ? (data.records as Json[]) : [];
            for (const record of listed) {
              if (typeof record.rkey === "string" && typeof record.cid === "string") {
                records.push({ rkey: record.rkey, cid: record.cid, value: record.value });
              }
            }
            cursor = listed.length > 0 && typeof data.cursor === "string" ? data.cursor : undefined;
          } while (cursor !== undefined && records.length < MAX_LISTED);
          return records;
        },
        true,
      );
      return result.kind === "ok" ? { ok: true, records: result.value } : { ok: false, failure: failureOf(result) };
    },
    allocateRkey: newRecordKey,
    // A space record's blobs are uploaded as a repo's are; the space record that names one keeps it.
    uploadPicture: createWebpUpload(pdsCall),
    recordCid,
    async applyWrites(did, writes, swapCommit) {
      const result = await call(
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did, type);
          let rev = "none";
          try {
            const head = await xrpc(agent, "com.atproto.space.getLatestCommit", { query: { space, repo: did } });
            const read = (head.commit as Json | undefined)?.rev;
            if (typeof read === "string") rev = read;
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
          if (rev !== swapCommit) return { kind: "conflict" as const };
          const data = await xrpc(agent, "com.atproto.space.applyWrites", {
            body: { space, repo: did, writes: writes.map(spaceWrite) },
          });
          return { kind: "saved" as const, records: recordsOf(data.results, writes) };
        },
        false,
      );
      if (result.kind === "transient" && result.code === "pds_unavailable")
        return { ok: false, failure: "unconfirmed" };
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value.kind === "conflict") return { ok: false, failure: "conflict" };
      const { records } = result.value;
      return records === undefined ? { ok: false, failure: "unconfirmed" } : { ok: true, records };
    },
  };
}

function spaceWrite(write: DocumentWrite) {
  const at = { collection: write.collection, rkey: write.rkey };
  if (write.op === "delete") return { $type: "com.atproto.space.applyWrites#delete", ...at };
  return { $type: `com.atproto.space.applyWrites#${write.op}`, ...at, value: { ...write.record } };
}

/** Each create's and update's record, in write order, or undefined when the answer does not match the writes. */
function recordsOf(results: unknown, writes: readonly DocumentWrite[]) {
  if (!Array.isArray(results) || results.length !== writes.length) return undefined;
  const records: { rkey: string; cid: string }[] = [];
  for (const [index, write] of writes.entries()) {
    if (write.op === "delete") continue;
    const answer = results[index] as Json | undefined;
    if (typeof answer?.cid !== "string" || typeof answer.uri !== "string" || !answer.uri.endsWith(`/${write.rkey}`))
      return undefined;
    records.push({ rkey: write.rkey, cid: answer.cid });
  }
  return records;
}

/**
 * The cards of a member's private page that `keep` lets through, read with the member's own grant (the personal space
 * admits nobody else), in the public profile's shape. None when the member has no space, or their grant cannot read it.
 */
export function createPrivatePages(pdsCall: PdsCall) {
  return {
    async read(
      did: Did,
      keep: (ref: CardRef) => boolean,
    ): Promise<{ readonly ok: true; readonly cards: readonly PublicCard[] } | { readonly ok: false }> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did);
          if (space === undefined) return [];
          const read = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
            try {
              const data = await xrpc(agent, "com.atproto.space.getRecord", {
                query: { space, repo: did, collection, rkey },
              });
              return { ok: true, value: data.value };
            } catch (error) {
              if (isNotFound(error)) return { ok: false, reason: "not_found" };
              throw error;
            }
          };
          const page = await publicPage(did, read, keep);
          if (!page.ok) throw new Error("private page could not be read");
          return page.cards;
        },
        { idempotent: true },
      );
      return result.kind === "ok" ? { ok: true, cards: result.value } : { ok: false };
    },
  };
}

/**
 * A library image in a member's personal space (a private card's picture), read with their own grant: its record at
 * version `cid`, then its file (com.atproto.space.getBlob), answered only when it is the WebP the record names
 * (image.ts `isRecordFile`). The caller decides first whether the viewer may see it.
 */
export function createPrivateImages(pdsCall: PdsCall) {
  return {
    async read(
      did: Did,
      rkey: string,
      cid: string,
    ): Promise<
      | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels: { width: number; height: number } }
      | { readonly ok: false; readonly reason: "not_found" }
    > {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did);
          if (space === undefined) return null;
          const record = await getRecord(agent, did, IMAGE_COLLECTION, rkey);
          if (record === null || record.cid !== cid) return null;
          const parsed = parseImageRecord(record.value);
          if (!parsed.ok) return null;
          const path = `/xrpc/com.atproto.space.getBlob?${new URLSearchParams({ space, repo: did, cid: blobCid(parsed.record.image) })}`;
          const response = await agent.fetchHandler(path, { method: "GET" });
          if (!response.ok) return null;
          const bytes = new Uint8Array(await response.arrayBuffer());
          return (await isRecordFile(parsed.record, bytes)) ? { bytes, pixels: parsed.record.aspectRatio } : null;
        },
        { idempotent: true },
      );
      return result.kind === "ok" && result.value !== null
        ? { ok: true, ...result.value }
        : { ok: false, reason: "not_found" };
    },
  };
}

/**
 * One record under a fixed key in the member's personal space (their preferences), read and written with their own
 * grant; the space is created on the first write. shortcut: the write takes no swap (com.atproto.space.putRecord
 * has none), so of two saves at once the later wins whole; add one when the space API does.
 */
export function createPrivateRecord(pdsCall: PdsCall, collection: string, rkey: string) {
  return {
    async load(did: Did): Promise<{ ok: true; value: unknown } | { ok: false; failure: StoreFailure }> {
      const result = await pdsCall(context(), did, (agent) => getRecord(agent, did, collection, rkey), {
        idempotent: true,
      });
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value === null ? null : result.value.value };
    },
    async save(
      did: Did,
      record: Readonly<Record<string, unknown>>,
    ): Promise<{ ok: true } | { ok: false; failure: StoreFailure }> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did);
          await xrpc(agent, "com.atproto.space.putRecord", { body: { space, repo: did, collection, rkey, record } });
        },
        { idempotent: true },
      );
      return result.kind === "ok" ? { ok: true } : { ok: false, failure: failureOf(result) };
    },
  };
}

/**
 * Who may read one of the member's audience spaces (followers, friends, the people chosen), as the member keeps it,
 * with their own grant: the space host enforces the list (com.atproto.memberspace.*), so a reader is admitted by the
 * protocol, not by this app. Members read only; the space is made on the first change.
 */
export function createMemberLists(pdsCall: PdsCall) {
  const call = <T>(did: Did, op: (agent: Agent) => Promise<T>, idempotent: boolean) =>
    pdsCall(context(), did, op, { idempotent }).then((result) =>
      result.kind === "ok"
        ? { ok: true as const, value: result.value }
        : { ok: false as const, failure: failureOf(result) },
    );
  return {
    /** Makes the space (or finds it), so others can write to it or be admitted; answers its address. */
    ensure: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>) =>
      call(
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did, type);
          if (type === INBOX) {
            const inbox = `at:space/${did}/${INBOX}/self` as const;
            if (space !== inbox) throw new Error("Unsupported inbox address");
            try {
              await agent.com.atproto.repo.putRecord({
                repo: did,
                collection: sh.unset.graph.declaration.$type,
                rkey: "self",
                record: sh.unset.graph.declaration.$build({ version: 1, inbox }),
              });
            } catch (error) {
              // Existing grants can still synchronize their inbox before consenting to public discovery.
              if (opFailure(error).kind !== "scope_missing") throw error;
            }
          }
          return space;
        },
        true,
      ),
    add: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>, members: readonly string[]) =>
      call(
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did, type);
          if (members.length === 0) return;
          await xrpc(agent, "com.atproto.memberspace.putMembers", {
            body: { space, members: members.map((member) => ({ did: member, read: true, write: false })) },
          });
        },
        true,
      ),
    /** Blocked accounts: listed in the inbox with neither read nor write (lexicons/sh/unset/space/inbox.json). */
    bar: (did: Did, members: readonly string[]) =>
      call(
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did, "sh.unset.space.inbox");
          if (members.length === 0) return;
          await xrpc(agent, "com.atproto.memberspace.putMembers", {
            body: { space, members: members.map((member) => ({ did: member, read: false, write: false })) },
          });
        },
        true,
      ),
    remove: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>, members: readonly string[]) =>
      call(
        did,
        async (agent) => {
          const space = await findSpace(agent, did, type);
          if (space === undefined || members.length === 0) return;
          await xrpc(agent, "com.atproto.memberspace.removeMembers", { body: { space, dids: members } });
        },
        true,
      ),
    list: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>) =>
      call(
        did,
        async (agent) => {
          const space = await findSpace(agent, did, type);
          if (space === undefined) return [];
          const found: string[] = [];
          let cursor: string | undefined;
          // shortcut: at most 10 pages of 100; page past that when a list grows longer.
          for (let page = 0; page < 10; page += 1) {
            const listed = await xrpc(agent, "com.atproto.memberspace.listMembers", {
              query: { space, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
            });
            const members = Array.isArray(listed.members)
              ? (listed.members as { did?: unknown; read?: unknown }[])
              : [];
            for (const member of members)
              if (typeof member.did === "string" && member.read === true) found.push(member.did);
            cursor = typeof listed.cursor === "string" ? listed.cursor : undefined;
            if (cursor === undefined) break;
          }
          return found;
        },
        true,
      ),
  };
}

/**
 * Records the member writes into someone else's member list space (a request or a notice into their inbox), with the
 * member's own grant (`include:sh.unset.authSpaces`, any authority's inbox). The record stays in the member's repo;
 * the other account's host decides whether it counts.
 */
export function createForeignSpaceWrites(pdsCall: PdsCall) {
  return {
    put: (did: Did, space: string, collection: string, rkey: string, record: Readonly<Record<string, unknown>>) =>
      pdsCall(
        context(),
        did,
        (agent) => xrpc(agent, "com.atproto.space.putRecord", { body: { space, repo: did, collection, rkey, record } }),
        { idempotent: true },
      ).then((result) =>
        result.kind === "ok"
          ? { ok: true as const, value: undefined }
          : { ok: false as const, failure: failureOf(result) },
      ),
    remove: (did: Did, space: string, collection: string, rkey: string) =>
      pdsCall(
        context(),
        did,
        async (agent) => {
          try {
            await xrpc(agent, "com.atproto.space.deleteRecord", { body: { space, repo: did, collection, rkey } });
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
        },
        { idempotent: true },
      ).then((result) =>
        result.kind === "ok"
          ? { ok: true as const, value: undefined }
          : { ok: false as const, failure: failureOf(result) },
      ),
  };
}

/** Any record of the member's own in their private space (their follows, friendships, answers), with their own grant. */
/** Records in the member's public repo, for the graph's public copies (domains/graph `published`). */
export function createPublicRecords(pdsCall: PdsCall) {
  const call = <T>(did: Did, op: (agent: Agent) => Promise<T>) =>
    pdsCall(context(), did, op, { idempotent: true }).then((result) =>
      result.kind === "ok"
        ? { ok: true as const, value: result.value }
        : { ok: false as const, failure: failureOf(result) },
    );
  return {
    list: (did: Did, collection: string) =>
      call(did, async (agent) => {
        const found: { rkey: string }[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 100; page++) {
          const { data } = await agent.com.atproto.repo.listRecords({
            repo: did,
            collection,
            limit: 100,
            ...(cursor === undefined ? {} : { cursor }),
          });
          found.push(...data.records.map((record) => ({ rkey: record.uri.split("/").pop() ?? "" })));
          if (data.cursor === undefined || data.cursor === "" || data.cursor === cursor) return found;
          cursor = data.cursor;
        }
        throw new Error("Repo record listing exceeded the page bound");
      }),
    put: (did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>) =>
      call(did, (agent) => agent.com.atproto.repo.putRecord({ repo: did, collection, rkey, record: { ...record } })),
    remove: (did: Did, collection: string, rkey: string) =>
      call(did, (agent) => agent.com.atproto.repo.deleteRecord({ repo: did, collection, rkey })),
  };
}

export function createPrivateRecords(pdsCall: PdsCall) {
  const done = <T>(result: PdsResult<T>) =>
    result.kind === "ok"
      ? { ok: true as const, value: result.value }
      : { ok: false as const, failure: failureOf(result) };
  return {
    get: (did: Did, collection: string, rkey: string) =>
      pdsCall(context(), did, (agent) => getRecord(agent, did, collection, rkey), { idempotent: true }).then((result) =>
        done(result),
      ),
    list: (did: Did, collection: string) =>
      pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did);
          if (space === undefined) return [];
          const found: { rkey: string; value: unknown }[] = [];
          const seen = new Set<string>();
          let cursor: string | undefined;
          for (let page = 0; page < 100; page++) {
            const listed = await xrpc(agent, "com.atproto.space.listRecords", {
              query: { space, repo: did, collection, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
            });
            const records = Array.isArray(listed.records)
              ? (listed.records as { rkey?: unknown; value?: unknown }[])
              : [];
            found.push(
              ...records.flatMap((record) =>
                typeof record.rkey === "string" ? [{ rkey: record.rkey, value: record.value }] : [],
              ),
            );
            cursor = typeof listed.cursor === "string" && listed.cursor !== "" ? listed.cursor : undefined;
            if (cursor === undefined) return found;
            if (seen.has(cursor)) throw new Error("Space record listing repeated a cursor");
            seen.add(cursor);
          }
          throw new Error("Space record listing exceeded the page bound");
        },
        { idempotent: true },
      ).then((result) => done(result)),
    put: (did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>) =>
      pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did);
          await xrpc(agent, "com.atproto.space.putRecord", { body: { space, repo: did, collection, rkey, record } });
        },
        { idempotent: true },
      ).then((result) => done(result)),
    remove: (did: Did, collection: string, rkey: string) =>
      pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did);
          if (space === undefined) return;
          try {
            await xrpc(agent, "com.atproto.space.deleteRecord", { body: { space, repo: did, collection, rkey } });
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
        },
        { idempotent: true },
      ).then((result) => done(result)),
  };
}

/** Every sh.unset record type (lexicons/sh/unset, type "record"); space-repo.test.ts keeps it in step. */
export const UNSET_RECORD_COLLECTIONS = [
  "sh.unset.actor.page",
  "sh.unset.actor.preferences",
  "sh.unset.actor.profile",
  "sh.unset.card",
  "sh.unset.chat.keyBackup",
  "sh.unset.embed.image",
  "sh.unset.gallery",
  "sh.unset.graph.answer",
  "sh.unset.graph.block",
  "sh.unset.graph.declaration",
  "sh.unset.graph.delivery",
  "sh.unset.graph.follow",
  "sh.unset.graph.followRequest",
  "sh.unset.graph.friend",
  "sh.unset.graph.friendRequest",
  "sh.unset.graph.mute",
  "sh.unset.graph.notice",
] as const;

/** How long the whole cleanup may take: a member with many cards and pictures needs many calls. */
const CLEANUP_MS = 60_000;

/** Deletes in one applyWrites call at most this many records (com.atproto.repo.applyWrites `writes.maxLength`). */
const WRITES_PER_CALL = 200;

const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / WRITES_PER_CALL) }, (_, at) =>
    items.slice(at * WRITES_PER_CALL, (at + 1) * WRITES_PER_CALL),
  );

/** Every record key the member wrote to `collection` in `space`. */
async function spaceKeys(agent: Agent, did: Did, space: string, collection: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const data = await xrpc(agent, "com.atproto.space.listRecords", {
      query: { space, repo: did, collection, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
    });
    const listed = Array.isArray(data.records) ? (data.records as Json[]) : [];
    for (const record of listed) if (typeof record.rkey === "string") keys.push(record.rkey);
    cursor = listed.length > 0 && typeof data.cursor === "string" ? data.cursor : undefined;
  } while (cursor !== undefined);
  return keys;
}

/** Every record key of `collection` in the member's public repo. */
async function repoKeys(agent: Agent, did: Did, collection: string): Promise<string[]> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const { data } = await agent.com.atproto.repo.listRecords({
      repo: did,
      collection,
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const record of data.records) keys.push(record.uri.slice(record.uri.lastIndexOf("/") + 1));
    cursor = data.records.length > 0 ? data.cursor : undefined;
  } while (cursor !== undefined);
  return keys;
}

/** What a member writes into another account's inbox: requests and notices (domains/graph/graph.ts). */
const INBOX_WRITES = ["sh.unset.graph.notice", "sh.unset.graph.followRequest", "sh.unset.graph.friendRequest"] as const;
/** The member's own graph records, each keyed by the other account's DID (an answer by `kind:did`). */
const GRAPH_SIDES = [
  "sh.unset.graph.follow",
  "sh.unset.graph.friend",
  "sh.unset.graph.answer",
  "sh.unset.graph.block",
  "sh.unset.graph.mute",
] as const;

/**
 * Every account the member may have written into the inbox of: those their own graph records name, and those on any
 * of their list spaces (followers, friends, the people chosen, and the inbox's barred accounts).
 */
async function correspondents(agent: Agent, did: Did): Promise<Set<string>> {
  const found = new Set<string>();
  const own = await findSpace(agent, did);
  if (own !== undefined) {
    for (const collection of GRAPH_SIDES) {
      for (const rkey of await spaceKeys(agent, did, own, collection)) {
        const at = rkey.indexOf("did:");
        if (at !== -1) found.add(rkey.slice(at));
      }
    }
    // Delivery keys are attempt IDs, so the recipient comes from the private record's subject.
    let cursor: string | undefined;
    do {
      const listed = await xrpc(agent, "com.atproto.space.listRecords", {
        query: {
          space: own,
          repo: did,
          collection: sh.unset.graph.delivery.$type,
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        },
      });
      const records = Array.isArray(listed.records) ? (listed.records as { value?: unknown }[]) : [];
      for (const record of records) {
        const parsed = sh.unset.graph.delivery.$safeParse(fromJson(record.value));
        if (parsed.success) found.add(parsed.value.subject);
      }
      cursor = records.length > 0 && typeof listed.cursor === "string" ? listed.cursor : undefined;
    } while (cursor !== undefined);
  }
  for (const type of Object.keys(SPACE_POLICIES) as SpaceType[]) {
    if (type === PRIVATE_SPACE) continue;
    const space = await findSpace(agent, did, type);
    if (space === undefined) continue;
    let cursor: string | undefined;
    do {
      const listed = await xrpc(agent, "com.atproto.memberspace.listMembers", {
        query: { space, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
      });
      const members = Array.isArray(listed.members) ? (listed.members as { did?: unknown }[]) : [];
      for (const member of members) if (typeof member.did === "string") found.add(member.did);
      cursor = members.length > 0 && typeof listed.cursor === "string" ? listed.cursor : undefined;
    } while (cursor !== undefined);
  }
  found.delete(did);
  return found;
}

/** Deletes the member's requests and notices from `other`'s inbox; an inbox that is gone holds nothing of theirs. */
async function clearInboxWrites(agent: Agent, did: Did, other: string) {
  const space = spaceOf(other, INBOX);
  for (const collection of INBOX_WRITES) {
    let keys: string[];
    try {
      keys = await spaceKeys(agent, did, space, collection);
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    for (const rkey of keys) {
      try {
        await xrpc(agent, "com.atproto.space.deleteRecord", { body: { space, repo: did, collection, rkey } });
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
  }
}

/**
 * Deletes every record Unset wrote on the member's PDS: the requests and notices they left in other members' inboxes
 * (found through their own graph records and list spaces, so these go first), each sh.unset.* collection of their
 * public repo, and their own records in each of their spaces. Records others left in their inbox are the writers' own
 * and stay. Pictures go with the records: a blob no record names is the PDS's to drop. Safe to run again; a run that
 * stopped part-way leaves only what it did not reach.
 * unverified: that the member's PDS lists their own records in another account's space (com.atproto.space.listRecords
 * with `repo` the member) has not been tried against a running PDS; space-repo.test.ts covers the calls made.
 */
export function createMemberRecordsCleanup(pdsCall: PdsCall) {
  return async (did: Did): Promise<"ok" | "session_ended" | "failed"> => {
    const result = await pdsCall(
      context(CLEANUP_MS),
      did,
      async (agent) => {
        for (const other of await correspondents(agent, did)) await clearInboxWrites(agent, did, other);
        const { data } = await agent.com.atproto.repo.describeRepo({ repo: did });
        for (const collection of data.collections.filter((name) => name.startsWith("sh.unset."))) {
          for (const keys of chunks(await repoKeys(agent, did, collection))) {
            await agent.com.atproto.repo.applyWrites({
              repo: did,
              writes: keys.map((rkey) => ({ $type: "com.atproto.repo.applyWrites#delete", collection, rkey })),
            });
          }
        }
        for (const type of Object.keys(SPACE_POLICIES) as SpaceType[]) {
          const space = await findSpace(agent, did, type);
          if (space === undefined) continue;
          for (const collection of UNSET_RECORD_COLLECTIONS) {
            for (const keys of chunks(await spaceKeys(agent, did, space, collection))) {
              await xrpc(agent, "com.atproto.space.applyWrites", {
                body: {
                  space,
                  repo: did,
                  writes: keys.map((rkey) => ({ $type: "com.atproto.space.applyWrites#delete", collection, rkey })),
                },
              });
            }
          }
        }
      },
      { idempotent: true, timeoutMs: CLEANUP_MS },
    );
    if (result.kind === "ok") return "ok";
    return result.kind === "auth_dead" ? "session_ended" : "failed";
  };
}
const KEY_COPY = { collection: "sh.unset.chat.keyBackup", rkey: "self" } as const;

/** Whether the session's grant may upload the copy's file; read from the stored token, so nothing is sent. */
async function grantWritesKeyCopy(agent: Agent): Promise<boolean> {
  const session = agent.sessionManager as { getTokenInfo?: (refresh: false) => Promise<{ scope: string }> };
  const info = await session.getTokenInfo?.(false).catch(() => null);
  return info != null && allowsKeyCopy(info.scope);
}

/** What `status` tells the page: whether the space can keep a copy, the grant can write one, and the last one's facts. */
export type KeyCopyStatus = {
  readonly available: boolean;
  readonly writable: boolean;
  readonly savedAt: string | null;
  readonly keyCount: number | null;
};

/**
 * The member's encrypted copy of their chat keys (lexicons/sh/unset/chat/keyBackup.json) in their personal space, with
 * their own grant: one record that names the file, replaced by each new copy. The file is ciphertext the chat page made
 * (apps/chat matrix/recovery.ts spaceCopy); nothing here can read it. `status` says whether the grant reaches the
 * space (a PDS without spaces, or a grant without them, does not), whether it may upload the file, and when the copy
 * was made with how many keys.
 */
export function createChatKeyCopies(pdsCall: PdsCall) {
  return {
    async status(did: Did): Promise<KeyCopyStatus | "unavailable"> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => ({
          record: await getRecord(agent, did, KEY_COPY.collection, KEY_COPY.rkey),
          writable: await grantWritesKeyCopy(agent),
        }),
        { idempotent: true },
      );
      if (result.kind === "transient") return "unavailable";
      if (result.kind !== "ok") return { available: false, writable: false, savedAt: null, keyCount: null };
      const { record, writable } = result.value;
      const parsed = record === null ? null : sh.unset.chat.keyBackup.$safeParse(fromJson(record.value));
      const saved = parsed?.success === true ? parsed.value : null;
      return { available: true, writable, savedAt: saved?.createdAt ?? null, keyCount: saved?.keyCount ?? null };
    },
    /**
     * Points the record at a newly uploaded file; the PDS drops the last copy's file it no longer names. The space comes
     * first and the call is never repeated, so a refusal rarely follows an upload.
     * shortcut: a file uploaded before putRecord fails stays in the PDS's temporary store, which atproto offers no call
     * to delete (a stock PDS keeps it unserved); upload after putRecord if a PDS ever takes a record before its blob.
     */
    async save(did: Did, file: Uint8Array, keyCount: number, now: Date): Promise<boolean> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did);
          const uploaded = await agent.fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: file,
          });
          const answer = (await uploaded.json().catch(() => ({}))) as Json;
          if (!uploaded.ok || typeof answer.blob !== "object" || answer.blob === null)
            throw uploadRefused(uploaded, answer);
          const record = {
            $type: KEY_COPY.collection,
            backup: answer.blob,
            version: 1,
            keyCount,
            createdAt: now.toISOString(),
          };
          if (!sh.unset.chat.keyBackup.$safeParse(fromJson(record)).success) throw new Error("key copy record");
          await xrpc(agent, "com.atproto.space.putRecord", { body: { space, repo: did, ...KEY_COPY, record } });
        },
        { idempotent: false },
      );
      return result.kind === "ok";
    },
    /** The file the record names, only when its bytes are the ones its CID names; null when there is no copy. */
    async read(did: Did): Promise<Uint8Array | null | "unavailable"> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did);
          if (space === undefined) return null;
          const record = await getRecord(agent, did, KEY_COPY.collection, KEY_COPY.rkey);
          if (record === null) return null;
          const parsed = sh.unset.chat.keyBackup.$safeParse(fromJson(record.value));
          if (!parsed.success) return null;
          const cid = blobCid(parsed.value.backup);
          const path = `/xrpc/com.atproto.space.getBlob?${new URLSearchParams({ space, repo: did, cid })}`;
          const response = await agent.fetchHandler(path, { method: "GET", headers: { [KEY_COPY_READ]: "1" } });
          if (!response.ok) throw new Error("key copy file unreadable");
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (!(await bytesMatchCid(cid, bytes))) throw new Error("key copy file does not match its record");
          return bytes;
        },
        { idempotent: true },
      );
      return result.kind === "ok" ? result.value : "unavailable";
    },
    /**
     * Deletes the copy; true when it is gone, or the PDS has no spaces to hold one. False when the PDS refused, the grant
     * lacks the scope, or the PDS could not be reached or the grant ended: the copy may still be there.
     */
    async remove(did: Did): Promise<boolean> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const space = await findSpace(agent, did).catch((error: unknown) => {
            if (isXrpcError(error, "MethodNotImplemented")) return undefined;
            throw error;
          });
          if (space === undefined) return;
          try {
            await xrpc(agent, "com.atproto.space.deleteRecord", { body: { space, repo: did, ...KEY_COPY } });
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
        },
        { idempotent: true },
      );
      return result.kind === "ok";
    },
  };
}

/** An uploadBlob refusal in the shape pds-errors.ts reads, as xrpc() throws one. */
function uploadRefused(response: Response, body: Json): Error {
  const error = typeof body.error === "string" ? body.error : "";
  return Object.assign(new Error("com.atproto.repo.uploadBlob"), {
    name: error === "" ? "Error" : error,
    error,
    status: response.status,
    headers: response.headers,
  });
}
