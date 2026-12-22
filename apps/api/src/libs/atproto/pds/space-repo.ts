// The member's private cards: the same CardRepo used for their public repo, over their personal space
// (`sh.unset.space.private`, personal policy; created on the first write). The SDK has no space methods, so calls go
// through the agent's own fetch handler (OAuth session and DPoP) and failures are thrown in the shape pds-errors.ts reads.
import { TID } from "@atproto/common-web";
import type { Agent } from "@atproto/api";
import { blobCid, fromJson, recordCid, sh } from "@unset-sh/lexicons";
import { stripMetadata } from "@unset-sh/picture-metadata";
import { isRecordFile, parseImageRecord } from "../../../domains/image/image.ts";
import { IMAGE_COLLECTION } from "../../../domains/page/page-commit.ts";
import { type CardLoad, type CardRepo, type ListedRecord, MAX_LISTED } from "../../../domains/page/card-repo.ts";
import type { DocumentWrite } from "../../../domains/page/page-commit.ts";
import {
  CARD_COLLECTION,
  type CardRef,
  type PublicCard,
  publicPage,
  type PublicRecordRead,
} from "../../../domains/page/public-page.ts";
import type { PrivateImagesPort } from "../../../modules/image/contracts.ts";
import type { StoreFailure } from "../../../domains/profile/store.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../domains/page/visibility.ts";
import {
  ANSWER,
  BLOCK,
  FOLLOW,
  FOLLOW_REQUEST,
  FRIEND,
  FRIEND_REQUEST,
  INBOX,
  MUTE,
  NOTICE,
  spaceOf,
} from "../../../domains/graph/graph.ts";
import type { Did } from "../../../domains/identity/index.ts";
import { createWebpUpload } from "./blob-upload.ts";
import type { PdsResult } from "./pds-call.ts";
import { opFailure } from "./pds-errors.ts";
import type { PdsCall } from "./repo-record.ts";
import { PRIVATE_SPACE } from "../oauth/scopes.ts";
import { type Fence, type FenceWrite, passFence, readFence } from "./space-fence.ts";
import {
  context,
  ensureSpace,
  findSpace,
  getRecord,
  isNotFound,
  type Json,
  SPACE_POLICIES,
  type SpaceType,
  xrpc,
} from "./space-client.ts";

export {
  /** @public Retained at the existing entry point for compatibility. */
  SPACE_POLICIES,
  type SpaceType,
} from "./space-client.ts";
export {
  createChatKeyCopies,
  /** @public Retained at the existing entry point for compatibility. */
  type KeyCopyStatus,
} from "./chat-key-copies.ts";

/** The member's spaces: the private one is personal; the others are member lists the member keeps. */
/** A new record key (a TID), for writers outside this file that name their own records. */
export const newRecordKey = (): string => TID.nextStr();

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

const NO_FENCE: Fence = { begun: false, newest: undefined };
const REFUSED_FENCE = new Set(["RecordNotFound", "RecordAlreadyExists"]);
/** What a save swaps on: the space's rev and its fence, as one string. */
const headOf = (rev: string, { begun, newest = "" }: Fence): string => [rev, begun ? "begun" : "", newest].join(" ");
function readHead(head: string): { readonly rev: string; readonly fence: Fence } {
  const [rev = "none", begun, newest] = head.split(" ");
  return { rev, fence: { begun: begun === "begun", newest: newest === "" ? undefined : newest } };
}

/** `unfenced` hears of each batch that went without the fence, for the log. */
export function createSpaceCardRepo(
  pdsCall: PdsCall,
  type: SpaceType = PRIVATE_SPACE,
  unfenced: () => void = () => undefined,
): CardRepo {
  const call = <T>(did: Did, op: (agent: Agent) => Promise<T>, idempotent: boolean) =>
    pdsCall(context(), did, op, { idempotent });
  const revOf = async (agent: Agent, did: Did, space: string): Promise<string> => {
    try {
      const data = await xrpc(agent, "com.atproto.space.getLatestCommit", { query: { space, repo: did } });
      const rev = (data.commit as Json | undefined)?.rev;
      return typeof rev === "string" ? rev : "none";
    } catch (error) {
      if (isNotFound(error)) return "none";
      throw error;
    }
  };
  /** Whether the batch that made fence record `key` landed; false too when the space gives no answer. */
  const landed = async (did: Did, key: string): Promise<boolean> => {
    const read = await call(
      did,
      async (agent) => {
        const space = await findSpace(agent, did, type);
        return space === undefined ? undefined : (await readFence(agent, did, space)).newest;
      },
      true,
    );
    return read.kind === "ok" && read.value === key;
  };
  return {
    // A space commit takes no swap, so what stands for the head here is the fence, which the batch itself ends
    // (space-fence.ts), and the rev, read again just before the write. shortcut: another app's or an older image's
    // write between that and ours is not seen, as it ends no fence; upgrade when the space API takes a swap.
    async latestCommit(did) {
      const result = await call(
        did,
        async (agent) => {
          const space = await findSpace(agent, did, type);
          if (space === undefined) return headOf("none", NO_FENCE);
          const [fence, rev] = await Promise.all([readFence(agent, did, space), revOf(agent, did, space)]);
          return headOf(rev, fence);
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
      const { rev, fence } = readHead(swapCommit);
      const pass = passFence(fence);
      const send = async (agent: Agent, space: string, all: readonly (DocumentWrite | FenceWrite)[]) => {
        const data = await xrpc(agent, "com.atproto.space.applyWrites", {
          body: { space, repo: did, writes: all.map(spaceWrite) },
        });
        // The fence's writes come last, and their records are nobody's business.
        return recordsOf(data.results, all)?.slice(0, writes.filter((write) => write.op !== "delete").length);
      };
      const result = await call(
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did, type);
          if ((await revOf(agent, did, space)) !== rev) return { kind: "conflict" as const };
          try {
            return { kind: "saved" as const, records: await send(agent, space, [...writes, ...pass.writes]) };
          } catch (error) {
            // A sign-in from before the fence may not write it, and the refusal wrote nothing. The member keeps their
            // page, with the protection it had before, until they sign in again. Decision 0024 says when this goes.
            if (opFailure(error).kind !== "scope_missing") throw error;
            unfenced();
            return { kind: "saved" as const, records: await send(agent, space, writes) };
          }
        },
        false,
      );
      if (result.kind === "ok" && result.value.kind === "conflict") return { ok: false, failure: "conflict" };
      if (result.kind === "ok" && result.value.records !== undefined)
        return { ok: true, records: result.value.records };
      // A refused fence: a later batch landed since the read, so what these writes were built from is gone.
      if (result.kind === "rejected" && REFUSED_FENCE.has(result.xrpcError)) return { ok: false, failure: "conflict" };
      const lost = result.kind === "ok" || (result.kind === "transient" && result.code === "pds_unavailable");
      if (!lost) return { ok: false, failure: failureOf(result) };
      if (!(await landed(did, pass.key))) return { ok: false, failure: "unconfirmed" };
      const kept = writes.filter((write) => write.op !== "delete");
      return {
        ok: true,
        records: await Promise.all(kept.map(async ({ rkey, record }) => ({ rkey, cid: await recordCid(record) }))),
      };
    },
  };
}

export function spaceWrite(write: DocumentWrite | FenceWrite) {
  const at = { collection: write.collection, rkey: write.rkey };
  if (write.op === "delete") return { $type: "com.atproto.space.applyWrites#delete", ...at };
  return { $type: `com.atproto.space.applyWrites#${write.op}`, ...at, value: { ...write.record } };
}

/** Each create's and update's record, in write order, or undefined when the answer does not match the writes. */
export function recordsOf(results: unknown, writes: readonly (DocumentWrite | FenceWrite)[]) {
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
 * A library image in a member's personal space (a private card's picture), read with their own grant: the record at
 * version `cid`, then its file (com.atproto.space.getBlob), answered only when it is the WebP the record names, with
 * Exif and XMP stripped as public-image.ts does. The caller decides first whether the viewer may see it.
 */
export function createPrivateImages(pdsCall: PdsCall): PrivateImagesPort {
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
          const path: `/${string}` = `/xrpc/com.atproto.space.getBlob?${new URLSearchParams({ space, repo: did, cid: blobCid(parsed.record.image) }).toString()}`;
          const response = await agent.fetchHandler(path, { method: "GET" });
          if (!response.ok) return null;
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (!(await isRecordFile(parsed.record, bytes))) return null;
          const stripped = stripMetadata(bytes);
          return stripped.ok ? { bytes: stripped.bytes, pixels: parsed.record.aspectRatio } : null;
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
 * grant; the space is created on the first write.
 */
export function createPrivateRecord(pdsCall: PdsCall, collection: string, rkey: string) {
  return {
    async load(
      did: Did,
    ): Promise<{ ok: true; value: unknown; cid: string | null } | { ok: false; failure: StoreFailure }> {
      const result = await pdsCall(context(), did, (agent) => getRecord(agent, did, collection, rkey), {
        idempotent: true,
      });
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value?.value ?? null, cid: result.value?.cid ?? null };
    },
    /**
     * Writes the record only if its CID is still `cid` (null: still absent). Space writes take no swapRecord
     * (com.atproto.space.putRecord, @atproto/pds 0.6.4), so the CID is read again just before the write. shortcut: a
     * write landing between that read and ours is not seen; callers serialize their own writes.
     */
    async saveOver(
      did: Did,
      record: Readonly<Record<string, unknown>>,
      cid: string | null,
    ): Promise<{ ok: true } | { ok: false; failure: StoreFailure | "conflict" }> {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const current = await getRecord(agent, did, collection, rkey);
          if ((current?.cid ?? null) !== cid) return "conflict" as const;
          const space = await ensureSpace(agent, did);
          await xrpc(agent, "com.atproto.space.putRecord", { body: { space, repo: did, collection, rkey, record } });
          return "saved" as const;
        },
        { idempotent: false },
      );
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return result.value === "conflict" ? { ok: false, failure: "conflict" } : { ok: true };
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
type Member = { did?: unknown; read?: unknown; write?: unknown };

async function listMembers(
  agent: Agent,
  did: Did,
  type: Exclude<SpaceType, typeof PRIVATE_SPACE>,
  keep: (member: Member) => boolean,
): Promise<string[]> {
  const space = await findSpace(agent, did, type);
  if (space === undefined) return [];
  const found: string[] = [];
  let cursor: string | undefined;
  // shortcut: at most 10 pages of 100; page past that when a list grows longer.
  for (let page = 0; page < 10; page += 1) {
    const listed = await xrpc(agent, "com.atproto.memberspace.listMembers", {
      query: { space, limit: 100, ...(cursor === undefined ? {} : { cursor }) },
    });
    const members = Array.isArray(listed.members) ? (listed.members as Member[]) : [];
    for (const member of members) if (typeof member.did === "string" && keep(member)) found.push(member.did);
    cursor = typeof listed.cursor === "string" ? listed.cursor : undefined;
    if (cursor === undefined) break;
  }
  return found;
}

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
    /** Blocked accounts: listed in the inbox with neither read nor write (packages/lexicons/lexicons/sh/unset/space/inbox.json). */
    bar: (did: Did, members: readonly string[]) =>
      call(
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did, INBOX);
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
    list: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE | typeof INBOX>) =>
      call(did, (agent) => listMembers(agent, did, type, (member) => member.read === true), true),
    /** The accounts `bar` listed in the inbox. */
    barred: (did: Did) =>
      call(
        did,
        (agent) => listMembers(agent, did, INBOX, (member) => member.read === false && member.write === false),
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

/** The member's space of `type` as their PDS names it, undefined when they have none, or null when it cannot answer. */
export function createSpaceFinder(pdsCall: PdsCall) {
  return async (did: Did, type: SpaceType): Promise<string | undefined | null> => {
    const result = await pdsCall(context(), did, (agent) => findSpace(agent, did, type), { idempotent: true });
    return result.kind === "ok" ? result.value : null;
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

/** Every sh.unset record type (packages/lexicons/lexicons/sh/unset, type "record"), listed so a bundled build cannot lose one. */
export const UNSET_RECORD_COLLECTIONS: readonly string[] = [
  // First, so a batch still on its way when the account is erased is refused and brings nothing back.
  sh.unset.fence.$type,
  sh.unset.actor.page.$type,
  sh.unset.actor.preferences.$type,
  sh.unset.actor.profile.$type,
  sh.unset.actor.style.$type,
  sh.unset.bookmark.$type,
  sh.unset.card.$type,
  sh.unset.chat.keyBackup.$type,
  sh.unset.community.joinForm.$type,
  sh.unset.embed.image.$type,
  sh.unset.gallery.$type,
  sh.unset.graph.answer.$type,
  sh.unset.graph.block.$type,
  sh.unset.graph.declaration.$type,
  sh.unset.graph.delivery.$type,
  sh.unset.graph.follow.$type,
  sh.unset.graph.followRequest.$type,
  sh.unset.graph.friend.$type,
  sh.unset.graph.friendRequest.$type,
  sh.unset.graph.mute.$type,
  sh.unset.graph.notice.$type,
  sh.unset.notification.settings.$type,
];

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
const INBOX_WRITES = [NOTICE, FOLLOW_REQUEST, FRIEND_REQUEST] as const;
/** The member's own graph records, each keyed by the other account's DID (an answer by `kind:did`). */
const GRAPH_SIDES = [FOLLOW, FRIEND, ANSWER, BLOCK, MUTE] as const;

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
        // One record the data model cannot read must not stop the erasure for good.
        try {
          const parsed = sh.unset.graph.delivery.$safeParse(fromJson(record.value));
          if (parsed.success) found.add(parsed.value.subject);
        } catch {
          continue;
        }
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
 * (found through their graph records and list spaces, so these go first), each sh.unset.* collection of their public
 * repo, and their own records in each space. Records others left in their inbox stay. Blobs no record names are the
 * PDS's to drop. Safe to run again. Once `stop` aborts, as when the sign-in lock is lost, or the time is up, no further
 * call is sent, whichever step it had reached (pds-call.ts `stop`); one already sent may still be carried out.
 * unverified: that the member's PDS lists their own records in another account's space (com.atproto.space.listRecords
 * with `repo` the member) has not been tried against a running PDS; space-repo.test.ts covers the calls made.
 */
export function createMemberRecordsCleanup(pdsCall: PdsCall) {
  return async (did: Did, stop?: AbortSignal): Promise<"ok" | "session_ended" | "failed"> => {
    const ctx = context(CLEANUP_MS);
    const deadline = stop === undefined ? ctx.deadline : AbortSignal.any([ctx.deadline, stop]);
    const result = await pdsCall(
      { ...ctx, deadline },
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
      { idempotent: true, timeoutMs: CLEANUP_MS, stop: deadline },
    );
    if (result.kind === "ok") return "ok";
    return result.kind === "auth_dead" ? "session_ended" : "failed";
  };
}
