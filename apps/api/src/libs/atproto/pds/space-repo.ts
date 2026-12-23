// The member's private cards: the same CardRepo used for their public repo, over their personal space
// (`sh.unset.space.private`, personal policy; created on the first write). The SDK has no space methods, so calls go
// through the agent's own fetch handler (OAuth session and DPoP) and failures are thrown in the shape pds-errors.ts reads.
import type { Logger } from "../../../shared/log/index.ts";
import { TID } from "@atproto/common-web";
import type { Agent } from "@atproto/api";
import { blobCid, recordCid, sh } from "@unset-sh/lexicons";
import { stripMetadata } from "@unset-sh/picture-metadata";
import { isRecordFile, parseImageRecord } from "../../../shared/records/image.ts";
import { IMAGE_COLLECTION } from "../../../shared/documents/page-commit.ts";
import { type GonePictures, withoutPicturesIn } from "../../../shared/documents/card-pictures.ts";
import { type CardLoad, type CardRepo, type ListedRecord } from "../../../shared/documents/card-repo.ts";
import type { DocumentWrite } from "../../../shared/documents/page-commit.ts";
import {
  CARD_COLLECTION,
  type CardRef,
  type PublicCard,
  publicPage,
  type PublicRecordRead,
} from "../../../shared/documents/public-page.ts";
import type { StoreFailure } from "../../../shared/store-failure.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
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
} from "../../../modules/graph/graph.ts";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { readingAnyDepth } from "../../../utils/json-depth.ts";
import type { Allowance } from "../listing.ts";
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
  listed,
  publicRecords,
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
          const pages = listed(agent, "com.atproto.space.listRecords", "records", { space, repo: did, collection });
          for await (const page of pages) {
            for (const { rkey, cid, value } of page) {
              if (typeof rkey === "string" && typeof cid === "string") records.push({ rkey, cid, value });
            }
          }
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
      gone?: GonePictures,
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
          const page = await publicPage(did, withoutPicturesIn(gone, read), keep);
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
 * Exif and XMP stripped as public-image.ts does. The caller decides first whether the viewer may see it, and checks it
 * for anyone but the owner (wiring/images.ts).
 */
export function createPrivateImages(pdsCall: PdsCall) {
  return {
    read: async (
      did: Did,
      rkey: string,
      cid: string,
    ): Promise<
      | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels: { width: number; height: number } }
      | { readonly ok: false; readonly reason: "not_found" }
    > => {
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

/** Finds the member's personal space or makes it, before anything is written to it. */
export const createPrivateSpace =
  (pdsCall: PdsCall) =>
  async (did: Did): Promise<{ ok: true } | { ok: false; failure: StoreFailure }> => {
    const result = await pdsCall(context(), did, (agent) => ensureSpace(agent, did), { idempotent: true });
    return result.kind === "ok" ? { ok: true } : { ok: false, failure: failureOf(result) };
  };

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
  for await (const page of listed(agent, "com.atproto.memberspace.listMembers", "members", { space })) {
    for (const member of page as Member[]) if (typeof member.did === "string" && keep(member)) found.push(member.did);
  }
  return found;
}

/** Half of what one listing may hold. */
const LONG_LIST_THOUSANDS = 5;

export function createMemberLists(pdsCall: PdsCall, log: Pick<Logger, "warn">) {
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
    add: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>, members: readonly string[]) => {
      let sent = 0;
      return call(
        did,
        async (agent) => {
          const space = await ensureSpace(agent, did, type);
          if (members.length === 0) return { repeated: false };
          sent += 1;
          await xrpc(agent, "com.atproto.memberspace.putMembers", {
            body: { space, members: members.map((member) => ({ did: member, read: true, write: false })) },
          });
          return { repeated: sent > 1 };
        },
        true,
      );
    },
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
    /** Those `add` listed; unavailable past 10,000 (../listing.ts), and logged from half of that on. */
    list: async (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE | typeof INBOX>) => {
      const list = await call(did, (agent) => listMembers(agent, did, type, (member) => member.read === true), true);
      const thousands = list.ok ? Math.floor(list.value.length / 1_000) : 0;
      if (thousands >= LONG_LIST_THOUSANDS) log.warn("graph.list_long", { count: thousands * 1_000 });
      return list;
    },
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
/** Records in the member's public repo, for the graph's public copies (modules/graph `published`). */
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
        for await (const page of publicRecords(agent, did, collection)) {
          for (const { rkey } of page) found.push({ rkey });
        }
        return found;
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
          const pages = listed(agent, "com.atproto.space.listRecords", "records", { space, repo: did, collection });
          for await (const page of pages) {
            for (const { rkey, value } of page) if (typeof rkey === "string") found.push({ rkey, value });
          }
          return found;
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

/** How long a try goes by what the tries before it cleared: the member may write to those people again. */
const EARLIER_MS = 60 * 60_000;

/** Deletes in one applyWrites call at most this many records (com.atproto.repo.applyWrites `writes.maxLength`). */
const WRITES_PER_CALL = 200;

const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / WRITES_PER_CALL) }, (_, at) =>
    items.slice(at * WRITES_PER_CALL, (at + 1) * WRITES_PER_CALL),
  );

/** What one listing that an erasure reads and keeps may take; no page of it is held. */
const erasureAllowance = (): Allowance => ({ memory: Number.POSITIVE_INFINITY, records: 100_000 });

type Server = Pick<Agent, "fetchHandler">;

/**
 * The member's PDS for listings read for their keys alone, so a record nested too deep is deleted like any other. A
 * listing whose values name correspondents never goes through here: one that cannot be read fails the try instead, and
 * nothing it might have named is deleted unseen.
 */
const forKeys = (agent: Agent): Server => ({
  fetchHandler: (path, init) => readingAnyDepth(() => agent.fetchHandler(path, init)),
});

/** Each page of the records the member wrote to `collection` in `space`. */
const spacePages = (agent: Server, did: Did, space: string, collection: string) =>
  listed(agent, "com.atproto.space.listRecords", "records", { space, repo: did, collection }, erasureAllowance());

/** How many pages one collection is emptied by, at most. */
const MOST_PAGES = 2_000;

/**
 * Empties a listing: deletes its first page and lists again from the start, until nothing is listed. A cursor would
 * skip records on a server that pages by position, and miss those written during the pass, which this also finds. A
 * delete that fails may still have been carried out, and sending it again is an error then, so the listing decides: a
 * page that comes back whole fails the try.
 */
async function emptied(
  pages: () => AsyncIterable<readonly Json[]>,
  remove: (page: readonly Json[]) => Promise<void>,
): Promise<void> {
  let tried: ReadonlySet<unknown> = new Set();
  let refusal: unknown = new Error("The server still lists what it deleted");
  for (let asked = 0; asked < MOST_PAGES; asked += 1) {
    const page = await firstOf(pages());
    if (page.length === 0) return;
    if (page.length >= tried.size && page.every(({ rkey }) => tried.has(rkey))) throw refusal;
    tried = new Set(page.map(({ rkey }) => rkey));
    try {
      await remove(page);
    } catch (error) {
      refusal = error;
    }
  }
  throw new Error("The collection has too many pages");
}

/** The first page that lists anything; an empty one may still lead to more. */
async function firstOf(pages: AsyncIterable<readonly Json[]>): Promise<readonly Json[]> {
  for await (const page of pages) if (page.length > 0) return page;
  return [];
}

const keysOf = (page: readonly Json[]) => page.flatMap(({ rkey }) => (typeof rkey === "string" ? [rkey] : []));

async function deleteFromSpace(agent: Agent, did: Did, space: string, collection: string, page: readonly Json[]) {
  for (const keys of chunks(keysOf(page))) {
    const writes = keys.map((rkey) => ({ $type: "com.atproto.space.applyWrites#delete", collection, rkey }));
    await xrpc(agent, "com.atproto.space.applyWrites", { body: { space, repo: did, writes } });
  }
}

/** What a member writes into another account's inbox: requests and notices (modules/graph/graph.ts). */
const INBOX_WRITES = [NOTICE, FOLLOW_REQUEST, FRIEND_REQUEST] as const;
const DELIVERY = sh.unset.graph.delivery.$type;
/** The member's own graph records that name another account. A block or mute is kept until the rest is gone. */
const GRAPH_SIDES = [FOLLOW, FRIEND, ANSWER, DELIVERY, BLOCK, MUTE] as const;
const KEPT_TO_THE_END: ReadonlySet<string> = new Set([BLOCK, MUTE]);

/** The account a graph record names: in its key (an answer's is `kind:did`), or a delivery's subject. */
function otherIn(collection: string, { rkey, value }: Json): string[] {
  if (collection === DELIVERY) {
    // Taken as it is, so a delivery off its lexicon still says whom it went to; one with no subject went to nobody.
    const subject = (value as Json | null | undefined)?.subject;
    return typeof subject === "string" ? [subject] : [];
  }
  const at = typeof rkey === "string" ? rkey.indexOf("did:") : -1;
  return at === -1 ? [] : [String(rkey).slice(at)];
}

/** How many inboxes are cleared at once. */
const INBOXES_AT_ONCE = 8;

/**
 * Deletes what the member wrote into other members' inboxes: of everyone their own graph records name, each such record
 * going once its inbox is clear, and of everyone on their list spaces (followers, friends, the people chosen, and the
 * inbox's barred accounts). Those lists stay as they are, so `before` keeps whose inbox an earlier try cleared: a long
 * list is named again from its start, and only the inboxes left are read.
 */
async function clearInboxes(agent: Agent, did: Did, before: Set<string>): Promise<void> {
  const cleared = new Set<string>([did]);
  const clear = async (others: readonly string[], done: ReadonlySet<string> = cleared) => {
    // A key that names no account has no inbox, and must not stop the erasure for good.
    const left = [...new Set(others)].filter(
      (other) => parseDid(other) !== null && !cleared.has(other) && !done.has(other),
    );
    for (let at = 0; at < left.length; at += INBOXES_AT_ONCE) {
      const group = left.slice(at, at + INBOXES_AT_ONCE);
      await Promise.all(group.map((other) => clearInboxWrites(agent, did, other)));
      for (const other of group) {
        cleared.add(other);
        before.add(other);
      }
    }
  };
  const own = await findSpace(agent, did);
  if (own !== undefined) {
    for (const collection of GRAPH_SIDES) {
      const server = collection === DELIVERY ? agent : forKeys(agent);
      const pages = () => spacePages(server, did, own, collection);
      const named = (page: readonly Json[]) => page.flatMap((record) => otherIn(collection, record));
      if (KEPT_TO_THE_END.has(collection)) {
        for await (const page of pages()) await clear(named(page), before);
        continue;
      }
      await emptied(pages, async (page) => {
        await clear(named(page));
        await deleteFromSpace(agent, did, own, collection, page);
      });
    }
  }
  for (const type of Object.keys(SPACE_POLICIES) as SpaceType[]) {
    if (type === PRIVATE_SPACE) continue;
    const space = await findSpace(agent, did, type);
    if (space === undefined) continue;
    const pages = listed(agent, "com.atproto.memberspace.listMembers", "members", { space }, erasureAllowance());
    for await (const page of pages) {
      await clear(
        page.flatMap((member) => (typeof member.did === "string" ? [member.did] : [])),
        before,
      );
    }
  }
}

/** Deletes the member's requests and notices from `other`'s inbox; an inbox that is gone holds nothing of theirs. */
async function clearInboxWrites(agent: Agent, did: Did, other: string) {
  const space = spaceOf(other, INBOX);
  for (const collection of INBOX_WRITES) {
    try {
      await emptied(
        () => spacePages(forKeys(agent), did, space, collection),
        async (page) => {
          for (const rkey of keysOf(page)) await deleteInboxWrite(agent, did, space, collection, rkey);
        },
      );
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
  }
}

async function deleteInboxWrite(agent: Agent, did: Did, space: string, collection: string, rkey: string) {
  try {
    await xrpc(agent, "com.atproto.space.deleteRecord", { body: { space, repo: did, collection, rkey } });
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

/**
 * Deletes every record Unset wrote on the member's PDS: the requests and notices they left in other members' inboxes
 * (found through their graph records and list spaces, so these go first), each sh.unset.* collection of their public
 * repo, and their own records in each space. Records others left in their inbox stay. Blobs no record names are the
 * PDS's to drop. Only a run that found every listing empty is `ok`; any other leaves less for the next. Once `stop`
 * aborts, as when the sign-in lock is lost, or the time is up, no further call is sent, whichever step it had reached
 * (pds-call.ts `stop`); one already sent may still be carried out. @atproto/pds 0.6.0 lists and deletes the member's
 * records in the inbox of another account it hosts too; unverified when that account is on another server.
 */
export function createMemberRecordsCleanup(pdsCall: PdsCall, timeoutMs = CLEANUP_MS) {
  /** Whose inboxes a member's earlier tries cleared. In memory: after a restart, or an hour, a try reads them again. */
  const earlier = new Map<Did, { readonly at: number; readonly cleared: Set<string> }>();
  return async (did: Did, stop?: AbortSignal): Promise<"ok" | "session_ended" | "failed"> => {
    for (const [member, { at }] of earlier) if (at < Date.now() - EARLIER_MS) earlier.delete(member);
    const cleared = earlier.get(did)?.cleared ?? new Set<string>();
    earlier.set(did, { at: Date.now(), cleared });
    const ctx = context(timeoutMs);
    const deadline = stop === undefined ? ctx.deadline : AbortSignal.any([ctx.deadline, stop]);
    const result = await pdsCall(
      { ...ctx, deadline },
      did,
      async (agent) => {
        await clearInboxes(agent, did, cleared);
        const { data } = await agent.com.atproto.repo.describeRepo({ repo: did });
        for (const collection of data.collections.filter((name) => name.startsWith("sh.unset."))) {
          await emptied(
            () => publicRecords(forKeys(agent), did, collection),
            async (page) => {
              for (const rkeys of chunks(keysOf(page))) {
                const writes = rkeys.map((rkey) => ({
                  $type: "com.atproto.repo.applyWrites#delete" as const,
                  collection,
                  rkey,
                }));
                await agent.com.atproto.repo.applyWrites({ repo: did, writes });
              }
            },
          );
        }
        for (const type of Object.keys(SPACE_POLICIES) as SpaceType[]) {
          const space = await findSpace(agent, did, type);
          if (space === undefined) continue;
          for (const collection of UNSET_RECORD_COLLECTIONS) {
            await emptied(
              () => spacePages(forKeys(agent), did, space, collection),
              (page) => deleteFromSpace(agent, did, space, collection, page),
            );
          }
        }
      },
      { idempotent: true, timeoutMs, stop: deadline },
    );
    if (result.kind === "ok") {
      earlier.delete(did);
      return "ok";
    }
    return result.kind === "auth_dead" ? "session_ended" : "failed";
  };
}
