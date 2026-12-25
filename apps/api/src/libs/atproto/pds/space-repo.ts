// The member's private cards: the same CardRepo used for their public repo, over their personal space
// (`sh.unset.space.private`, personal policy; created on the first write). Every call goes over the member's own OAuth
// session (space-client.ts).
import { AsyncLocalStorage } from "node:async_hooks";
import type { MemberRecordsPort } from "../../../modules/account/contracts.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { TID } from "@atproto/common-web";
import type { Client } from "@atproto/lex-client";
import { blobCid, recordCid, sh } from "@unset-sh/lexicons";
import { community } from "@unset-sh/lexicons/community";
import { stripMetadata } from "@unset-sh/picture-metadata";
import { isRecordFile, parseImageRecord } from "../../../shared/records/image.ts";
import { IMAGE_COLLECTION, onlyLosesCards } from "../../../shared/documents/page-commit.ts";
import { type GonePictures, withoutPicturesIn } from "../../../shared/documents/card-pictures.ts";
import {
  type CardLoad,
  type ListedRecord,
  type ReadUntil,
  type SpaceCardRepo,
} from "../../../shared/documents/card-repo.ts";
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
import { ANSWER, BLOCK, FOLLOW, FRIEND, INBOX, MUTE, spaceOf } from "../../../modules/graph/graph.ts";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import { cutBelow, readingAnyDepth } from "../../../utils/json-depth.ts";
import { type Json, LISTED } from "../as-sent.ts";
import { type Allowance, UnclearEndError } from "../listing.ts";
import { createWebpUpload } from "./blob-upload.ts";
import type { PdsResult } from "./pds-call.ts";
import { opFailure } from "./pds-errors.ts";
import { memberClient } from "./repo-client.ts";
import type { PdsCall } from "./repo-record.ts";
import { ASKS_FOR_PLUGIN_SPACES, maySignInDelete, PLUGIN_SPACE, PRIVATE_SPACE, SCOPE } from "../oauth/scopes.ts";
import { privateSpaceOf, readAs } from "./view-reads.ts";
import { type Fence, type FenceWrite, passFence, readFence } from "./space-fence.ts";
import {
  allSpaces,
  applyWrites,
  clearRecords,
  context,
  deleteRecord,
  ensureSpace,
  findSpace,
  getRecord,
  isNotFound,
  isRecordVersion,
  latestRev,
  type ListedSpaceType,
  narrowerThanOurs,
  othersClosed,
  publicRecords,
  putMembers,
  createRecord,
  putRecord,
  readFile,
  readRecord,
  recordIn,
  removeMembers,
  rulesKept,
  SPACE_POLICIES,
  spaceMembers,
  underOurRules,
  usedOf,
  spaceRecords,
  type SpaceType,
  UNCHECKED,
} from "./space-client.ts";

export {
  /** @public Retained at the existing entry point for compatibility. */
  SPACE_POLICIES,
  type ListedSpaceType,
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

/** The record key (a TID) of one moment and clock id, 0 to 1023: the same for the same two. */
export const recordKeyAt = (microseconds: number, clockId: number): string =>
  TID.fromTime(microseconds, clockId).toString();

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

/** What a caller here is told of a PDS call: its value, or why there is none. */
const outcomeOf = <T>(result: PdsResult<T>) =>
  result.kind === "ok"
    ? { ok: true as const, value: result.value }
    : { ok: false as const, failure: failureOf(result) };

const NO_FENCE: Fence = { begun: false, newest: undefined };
/** What a batch is refused with when another ended the fence it names. */
export const REFUSED_FENCE = new Set(["RecordNotFound", "RecordAlreadyExists"]);
/** What a save swaps on: the space's rev and its fence, as one string. */
const headOf = (rev: string, { begun, newest = "" }: Fence): string => [rev, begun ? "begun" : "", newest].join(" ");
function readHead(head: string): { readonly rev: string; readonly fence: Fence } {
  const [rev = "none", begun, newest] = head.split(" ");
  return { rev, fence: { begun: begun === "begun", newest: newest === "" ? undefined : newest } };
}

const isPageUpdate = (write: DocumentWrite) => write.op === "update" && write.collection === PAGE_COLLECTION;

/**
 * Whether `writes`, deletes and updates of the page, leave nothing in `space` that is not there now. Such a save is never
 * held up by who may read the space: it leaves less for them. The page is read before the space's rev is compared, so it
 * is the one the save was built on.
 */
async function takesAway(client: Client, space: string, writes: readonly DocumentWrite[]): Promise<boolean> {
  for (const write of writes) {
    if (write.op === "delete") continue;
    const stored = await recordIn(client, space, { collection: write.collection, rkey: write.rkey });
    if (stored === null || !onlyLosesCards(stored.value, write.record)) return false;
  }
  return true;
}

/** A grant that may not write the fence saves nothing here: `scope_missing`, until the member signs in again. */
export function createSpaceCardRepo(
  pdsCall: PdsCall,
  type: SpaceType = PRIVATE_SPACE,
  known: () => Map<string, string> | undefined = () => undefined,
): SpaceCardRepo {
  const together = new AsyncLocalStorage<Map<string, string>>();
  const remembered = () => known() ?? together.getStore();
  const ask = <T>(did: Did, op: (client: Client) => Promise<T>, until?: ReadUntil) =>
    readAs(pdsCall, did, (_agent, client) => op(client), { ...context(), ...until });
  /** The member's space, found once in a turn: `find` is not asked again for one that is there. */
  const spaceFor = async <T extends string | undefined>(did: Did, find: () => Promise<T>): Promise<T | string> => {
    const key = `${type} ${did}`;
    const found = remembered()?.get(key) ?? (await find());
    if (found !== undefined) remembered()?.set(key, found);
    return found;
  };
  const spaceOfMember = (client: Client, did: Did) => spaceFor(did, () => findSpace(client, did, type));
  const revOf = async (client: Client, space: string): Promise<string> => (await latestRev(client, space)) ?? "none";
  /** Whether the batch that made fence record `key` landed; false too when the space gives no answer. */
  const landed = async (did: Did, key: string): Promise<boolean> => {
    const read = await ask(did, async (client) => {
      const space = await spaceOfMember(client, did);
      return space === undefined ? undefined : (await readFence(client, space)).newest;
    });
    return read.kind === "ok" && read.value === key;
  };
  const read = async (client: Client, did: Did, collection: string, rkey: string) =>
    recordIn(client, await spaceOfMember(client, did), { collection, rkey });
  return {
    // A space commit takes no swap, so what stands for the head here is the fence, which the batch itself ends
    // (space-fence.ts), and the rev, read again just before the write. shortcut: another app's or an older image's
    // write between that and ours is not seen, as it ends no fence; upgrade when the space API takes a swap.
    async latestCommit(did) {
      const result = await ask(did, async (client) => {
        const space = await spaceOfMember(client, did);
        if (space === undefined) return headOf("none", NO_FENCE);
        const [fence, rev] = await Promise.all([readFence(client, space), revOf(client, space)]);
        return headOf(rev, fence);
      });
      return result.kind === "ok" ? { ok: true, cid: result.value } : { ok: false, failure: failureOf(result) };
    },
    async revision(did, until) {
      const result = await ask(
        did,
        async (client) => {
          const space = await spaceOfMember(client, did);
          return space === undefined ? "none" : revOf(client, space);
        },
        until,
      );
      return result.kind === "ok" ? { ok: true, rev: result.value } : { ok: false, failure: failureOf(result) };
    },
    async refuseLate(did) {
      const result = await pdsCall(
        context(),
        did,
        async (_agent, client) => {
          const space = await spaceOfMember(client, did);
          if (space === undefined) return;
          await applyWrites(client, space, passFence(await readFence(client, space)).writes.map(spaceWrite));
        },
        { idempotent: false },
      );
      // A sign-in that may not end this fence is no exception. No version of unset asked for one that may still write the
      // copies, and a member can only leave a whole space out, but the PDS gives it to a client that asks
      // (space-grant.check.ts): then a batch on its way could land after the copies were made.
      return result.kind === "ok";
    },
    asOne: (reads) => together.run(new Map(), reads),
    async loadPage(did, until) {
      const result = await ask(did, (client) => read(client, did, PAGE_COLLECTION, MAIN_PAGE), until);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value === null ? null : result.value.value };
    },
    async loadCard(did, rkey): Promise<CardLoad> {
      const result = await ask(did, (client) => read(client, did, CARD_COLLECTION, rkey));
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value === null) return { ok: false, failure: "not_found" };
      return { ok: true, value: result.value.value, cid: result.value.cid };
    },
    async listRecords(did, collection, until, clearEnd) {
      const result = await ask(
        did,
        async (client) => {
          const space = await spaceOfMember(client, did);
          const records: ListedRecord[] = [];
          if (space === undefined) return records;
          const pages = spaceRecords(client, space, collection, undefined, false, clearEnd);
          for await (const page of pages) {
            for (const { rkey, cid, value } of page) {
              records.push({ rkey: rkey as string, cid: cid as string, value });
            }
          }
          return records;
        },
        until,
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
      const send = async (client: Client, space: string, all: readonly (DocumentWrite | FenceWrite)[]) => {
        const results = await applyWrites(client, space, all.map(spaceWrite));
        // The fence's writes come last, and their records are nobody's business.
        return recordsOf(results, all)?.slice(0, writes.filter((write) => write.op !== "delete").length);
      };
      const result = await pdsCall(
        context(),
        did,
        async (_agent, client) => {
          const mayTakeAway = writes.every((write) => write.op === "delete" || isPageUpdate(write));
          const known = mayTakeAway ? await spaceOfMember(client, did) : remembered()?.get(`${type} ${did}`);
          // One an earlier read of this turn found was not asked for its rules.
          const space =
            known === undefined
              ? await spaceFor(did, () => ensureSpace(client, did, type))
              : mayTakeAway && (await takesAway(client, known, writes))
                ? known
                : await underOurRules(client, known, type);
          if ((await revOf(client, space)) !== rev) return { kind: "conflict" as const };
          return { kind: "saved" as const, records: await send(client, space, [...writes, ...pass.writes]) };
        },
        { idempotent: false },
      );
      if (result.kind === "ok" && result.value.kind === "conflict") return { ok: false, failure: "conflict" };
      if (result.kind === "ok" && result.value.records !== undefined)
        return { ok: true, records: result.value.records };
      // A refused fence: a later batch landed since the read, so what these writes were built from is gone.
      if (result.kind === "rejected" && REFUSED_FENCE.has(result.xrpcError)) return { ok: false, failure: "conflict" };
      const lost = result.kind === "ok" || (result.kind === "transient" && result.code === "pds_unavailable");
      // Our PDS sends a 429 before it writes; a proxy or another PDS may send one after (pds-errors.ts WROTE_NOTHING).
      const limited = result.kind === "transient" && result.code === "pds_rate_limited";
      if (!lost && !limited) return { ok: false, failure: failureOf(result) };
      if (!(await landed(did, pass.key))) return { ok: false, failure: limited ? failureOf(result) : "unconfirmed" };
      const kept = writes.filter((write) => write.op !== "delete");
      return {
        ok: true,
        records: await Promise.all(kept.map(async ({ rkey, record }) => ({ rkey, cid: await recordCid(record) }))),
      };
    },
  };
}

type RecordUpdate = Omit<Extract<FenceWrite, { op: "create" }>, "op"> & { readonly op: "update" };

export function spaceWrite(write: DocumentWrite | FenceWrite | RecordUpdate) {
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
    const cid = answer?.cid;
    if (!isRecordVersion(write.collection, { rkey: write.rkey, cid })) return undefined;
    if (typeof answer?.uri !== "string" || !answer.uri.endsWith(`/${write.rkey}`)) return undefined;
    records.push({ rkey: write.rkey, cid: cid as string });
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
    ): Promise<
      | {
          readonly ok: true;
          readonly cards: readonly PublicCard[];
          readonly listed: readonly CardRef[];
          readonly leftOut?: number;
        }
      | { readonly ok: false; readonly listed: readonly CardRef[] | null }
    > {
      // Outside the call, which may be made again: what its last read of the page said holds when a later read fails.
      let listed: CardRef[] | null = null;
      const result = await readAs(pdsCall, did, async (_agent, client) => {
        const space = await privateSpaceOf(client, did);
        if (space === undefined) {
          listed = [];
          return { cards: [] };
        }
        const read = async (collection: string, rkey: string): Promise<PublicRecordRead> => {
          try {
            return { ok: true, value: (await readRecord(client, space, { collection, rkey })).value };
          } catch (error) {
            if (isNotFound(error)) return { ok: false, reason: "not_found" };
            throw error;
          }
        };
        const refs: CardRef[] = [];
        const page = await publicPage(did, withoutPicturesIn(gone, read), (ref) => {
          refs.push(ref);
          listed = refs;
          return keep(ref);
        });
        if (!page.ok) throw new Error("private page could not be read");
        listed = refs;
        return { cards: page.cards, ...(page.leftOut === undefined ? {} : { leftOut: page.leftOut }) };
      });
      return result.kind === "ok" ? { ok: true, ...result.value, listed: listed ?? [] } : { ok: false, listed };
    },
  };
}

/**
 * A library image in a member's personal space (a private card's picture), read with their own grant: the record at
 * version `cid`, then its file (com.atproto.space.getBlob), answered only when it is the WebP the record names, with
 * Exif and XMP stripped as public-image.ts does. `not_found` only when the PDS says so: one it, or the member's ended
 * sign-in, keeps from being read now is `unavailable`. The caller decides first whether the viewer may see it, and checks it
 * for anyone but the owner (wiring/images.ts). `readWithin`: in
 * `ms` at most.
 */
export function createPrivateImages(pdsCall: PdsCall) {
  const readWithin = async (
    ms: number | undefined,
    did: Did,
    rkey: string,
    cid: string,
  ): Promise<
    | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels: { width: number; height: number } }
    | { readonly ok: false; readonly reason: "not_found" | "unavailable" }
  > => {
    const result = await pdsCall(
      context(ms),
      did,
      async (_agent, client) => {
        const space = await findSpace(client, did);
        if (space === undefined) return null;
        const record = await recordIn(client, space, { collection: IMAGE_COLLECTION, rkey });
        if (record === null || record.cid !== cid) return null;
        const parsed = parseImageRecord(record.value);
        if (!parsed.ok) return null;
        const bytes = await readFile(client, space, blobCid(parsed.record.image));
        if (bytes === null || !(await isRecordFile(parsed.record, bytes))) return null;
        const stripped = stripMetadata(bytes);
        return stripped.ok ? { bytes: stripped.bytes, pixels: parsed.record.aspectRatio } : null;
      },
      { idempotent: true },
    );
    if (result.kind !== "ok") return { ok: false, reason: "unavailable" };
    return result.value === null ? { ok: false, reason: "not_found" } : { ok: true, ...result.value };
  };
  return { readWithin, read: (did: Did, rkey: string, cid: string) => readWithin(undefined, did, rkey, cid) };
}

/** Finds the member's personal space or makes it, before anything is written to it. */
export const createPrivateSpace =
  (pdsCall: PdsCall) =>
  async (did: Did): Promise<{ ok: true } | { ok: false; failure: StoreFailure }> => {
    const result = await pdsCall(context(), did, (_agent, client) => ensureSpace(client, did), { idempotent: true });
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
      const result = await pdsCall(context(), did, (_agent, client) => getRecord(client, did, collection, rkey), {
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
        async (_agent, client) => {
          const current = await getRecord(client, did, collection, rkey);
          if ((current?.cid ?? null) !== cid) return "conflict" as const;
          const space = await ensureSpace(client, did);
          await putRecord(client, space, { collection, rkey }, record);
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
        async (_agent, client) => {
          const space = await ensureSpace(client, did);
          await putRecord(client, space, { collection, rkey }, record);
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
type Member = { did: string; read: boolean; write: boolean };

async function listMembers(
  client: Client,
  did: Did,
  type: Exclude<SpaceType, typeof PRIVATE_SPACE>,
  keep: (member: Member) => boolean,
): Promise<string[]> {
  const space = await findSpace(client, did, type);
  if (space === undefined) return [];
  const found: string[] = [];
  for await (const page of spaceMembers(client, space)) {
    for (const member of page as Member[]) if (keep(member)) found.push(member.did);
  }
  return found;
}

/** Half of what one listing may hold. */
const LONG_LIST_THOUSANDS = 5;

export function createMemberLists(pdsCall: PdsCall, log: Pick<Logger, "warn">) {
  const call = <T>(did: Did, op: (client: Client) => Promise<T>, idempotent: boolean) =>
    pdsCall(context(), did, (_agent, client) => op(client), { idempotent }).then(outcomeOf);
  return {
    /** Makes the space (or finds it), so others can write to it or be admitted; answers its address. */
    ensure: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>) =>
      call(
        did,
        async (client) => {
          const space = await ensureSpace(client, did, type);
          if (type === INBOX) {
            const inbox = `at:space/${did}/${INBOX}/self` as const;
            if (space !== inbox) throw new Error("Unsupported inbox address");
            try {
              await client.putRecord(sh.unset.graph.declaration.$build({ version: 1, inbox }), "self", UNCHECKED);
            } catch (error) {
              // Existing grants can still synchronize their inbox before consenting to public discovery.
              if (opFailure(error).kind !== "scope_missing") throw error;
            }
          }
          return space;
        },
        true,
      ),
    /**
     * Lets `members` read. It may be sent again after an answer that was lost, and says so: an earlier one may still land
     * once someone was taken off, so whoever calls this checks the list afterwards (`admit` in modules/graph/context.ts).
     */
    add: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>, members: readonly string[]) => {
      let sent = 0;
      return call(
        did,
        async (client) => {
          const space = await ensureSpace(client, did, type);
          if (members.length === 0) return { repeated: false };
          sent += 1;
          await putMembers(
            client,
            space,
            members.map((member) => ({ did: member, read: true, write: false })),
          );
          return { repeated: sent > 1 };
        },
        true,
      );
    },
    /** Blocked accounts: listed in the inbox with neither read nor write (packages/lexicons/lexicons/sh/unset/space/inbox.json). */
    bar: (did: Did, members: readonly string[]) =>
      call(
        did,
        async (client) => {
          const space = await ensureSpace(client, did, INBOX);
          if (members.length === 0) return;
          await putMembers(
            client,
            space,
            members.map((member) => ({ did: member, read: false, write: false })),
          );
        },
        true,
      ),
    /** Takes `members` off. As with `add`, it says whether it was sent again, so an earlier one may still land. */
    remove: (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE>, members: readonly string[]) => {
      let sent = 0;
      return call(
        did,
        async (client) => {
          const space = await findSpace(client, did, type);
          if (space === undefined || members.length === 0) return { repeated: false };
          sent += 1;
          await removeMembers(client, space, members);
          return { repeated: sent > 1 };
        },
        true,
      );
    },
    /** Those `add` listed; unavailable past 10,000 (../listing.ts), and logged from half of that on. */
    list: async (did: Did, type: Exclude<SpaceType, typeof PRIVATE_SPACE | typeof INBOX>) => {
      const list = await call(did, (client) => listMembers(client, did, type, (member) => member.read === true), true);
      const thousands = list.ok ? Math.floor(list.value.length / 1_000) : 0;
      if (thousands >= LONG_LIST_THOUSANDS) log.warn("graph.list_long", { count: thousands * 1_000 });
      return list;
    },
    /** The accounts `bar` listed in the inbox. */
    barred: (did: Did) =>
      call(
        did,
        (client) => listMembers(client, did, INBOX, (member) => member.read === false && member.write === false),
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
    /** Never over what is there: false then, which a second try after a lost answer gets too. For a record that is not changed, whose grant has no update. */
    create: (did: Did, space: string, collection: string, rkey: string, record: Readonly<Record<string, unknown>>) =>
      pdsCall(context(), did, (_agent, client) => createRecord(client, space, { collection, rkey }, record), {
        idempotent: true,
      }).then(outcomeOf),
    put: (did: Did, space: string, collection: string, rkey: string, record: Readonly<Record<string, unknown>>) =>
      pdsCall(context(), did, (_agent, client) => putRecord(client, space, { collection, rkey }, record), {
        idempotent: true,
      }).then((result) =>
        result.kind === "ok"
          ? { ok: true as const, value: undefined }
          : { ok: false as const, failure: failureOf(result) },
      ),
    remove: (did: Did, space: string, collection: string, rkey: string) =>
      pdsCall(
        context(),
        did,
        async (_agent, client) => {
          await deleteRecord(client, space, { collection, rkey });
        },
        { idempotent: true },
      ).then((result) =>
        result.kind === "ok"
          ? { ok: true as const, value: undefined }
          : { ok: false as const, failure: failureOf(result) },
      ),
  };
}

/** A record as the client's own call for the public repo takes it. */
type PublicRecord = Parameters<Client["putRecord"]>[0];

/** Records in the member's public repo, for the graph's public copies (modules/graph `published`). */
export function createPublicRecords(pdsCall: PdsCall) {
  const call = <T>(did: Did, op: (client: Client) => Promise<T>) =>
    pdsCall(context(), did, (_agent, client) => op(client), { idempotent: true }).then(outcomeOf);
  return {
    list: (did: Did, collection: string) =>
      call(did, async (client) => {
        const found: { rkey: string }[] = [];
        for await (const page of publicRecords(client, collection)) {
          for (const { rkey } of page) found.push({ rkey });
        }
        return found;
      }),
    /** Writes the record and answers its cid. */
    put: (did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>) =>
      call(did, (client) => client.putRecord({ ...record, $type: collection } as PublicRecord, rkey, UNCHECKED)),
    remove: (did: Did, collection: string, rkey: string) =>
      call(did, (client) => client.deleteRecord(collection as PublicRecord["$type"], rkey, UNCHECKED)),
  };
}

/**
 * The member's one space of `type` as their PDS names it, undefined when they have none, or null when that cannot be
 * told: the PDS gives no answer, or names several, of which one would be taken for all they keep.
 */
export function createSpaceFinder(pdsCall: PdsCall) {
  return async (did: Did, type: SpaceType): Promise<string | undefined | null> => {
    const result = await pdsCall(context(), did, (_agent, client) => allSpaces(client, did, type), {
      idempotent: true,
    });
    return result.kind === "ok" && result.value.length < 2 ? result.value[0] : null;
  };
}

/**
 * Looks at the rules of each space `did` has, also for a member who writes nothing. One unset uses that others can read is
 * put right, and the member is told of each (pds-call.ts); one it uses that keeps out who it is for is only told of, with
 * `limited`. Plugins' spaces are looked at one by one and only told of. False when one of them could not be asked now.
 */
export const createSpaceCheck =
  (pdsCall: PdsCall, limited: (did: Did, type: SpaceType) => Promise<void>) =>
  async (did: Did): Promise<boolean> => {
    let asked = true;
    const look = async <T>(op: (client: Client) => Promise<T>): Promise<T | undefined> => {
      const result = await pdsCall(context(), did, (_agent, client) => op(client), { idempotent: true });
      if (result.kind === "transient") asked = false;
      return result.kind === "ok" ? result.value : undefined;
    };
    for (const type of Object.keys(SPACE_POLICIES) as SpaceType[]) {
      const all = (await look((client) => allSpaces(client, did, type))) ?? [];
      const used = usedOf(did, type, all);
      if (used === undefined) continue;
      const narrower = await look(async (client) => narrowerThanOurs(type, await rulesKept(client, used, type)));
      if (narrower === true) await limited(did, type);
      // Last, so that the newest thing the member reads of these spaces is that one is open.
      const others = all.filter((space) => space !== used);
      if (others.length > 0) await look((client) => othersClosed(client, others, type));
    }
    const plugins = ASKS_FOR_PLUGIN_SPACES ? await look((client) => allSpaces(client, did, PLUGIN_SPACE)) : undefined;
    for (const space of plugins ?? []) await look((client) => othersClosed(client, [space], PLUGIN_SPACE));
    return asked;
  };

/** How often a change of private records is built anew when another batch lands first, such as a save of the page. */
const FENCED_TRIES = 5;

/**
 * The member's own records in their private space. Whoever writes them works under a lease and may lose it with a write
 * on its way. No single write to a space takes a condition (@atproto/pds 0.6.0: `space.putRecord` and
 * `space.deleteRecord` have no swap, and actor-store/space/transactor.js says no space lexicon offers one yet), so each
 * goes in a batch that ends the fence (space-fence.ts). The fence is read first and the lease is asked as the batch leaves: whoever holds the lease next
 * writes later than that, and what is still on its way is refused from their first batch on.
 */
export function createPrivateRecords(pdsCall: PdsCall) {
  /** Each of `keys`, null where there is none, over one session and one look for the space. */
  const getAll = (did: Did, keys: readonly (readonly [collection: string, rkey: string])[]) =>
    readAs(pdsCall, did, async (_agent, client) => {
      const space = await privateSpaceOf(client, did);
      if (space === undefined) return keys.map(() => null);
      return Promise.all(keys.map(([collection, rkey]) => recordIn(client, space, { collection, rkey })));
    }).then(outcomeOf);
  /**
   * Ends the fence with `write` in the same batch. Without `write`, and for a delete of what is not there, on its own.
   * `version`: what is removed may only be that; another is left, and answered.
   */
  const change = async (did: Did, write?: Upsert | Removal, version?: string) => {
    const result = await pdsCall(
      context(),
      did,
      async (_agent, client) => {
        const space = write?.op === "put" ? await ensureSpace(client, did) : await findSpace(client, did);
        if (space === undefined) return undefined;
        for (let tried = 1; ; tried += 1) {
          try {
            const fence = await readFence(client, space);
            const held = write === undefined ? null : await recordIn(client, space, write);
            if (version !== undefined && held !== null && held.cid !== version) return held.cid;
            const writes = [...stepsOf(write, held !== null), ...passFence(fence).writes];
            await applyWrites(client, space, writes.map(spaceWrite));
            return undefined;
          } catch (error) {
            const failure = opFailure(error);
            const overtaken = failure.kind === "rejected" && REFUSED_FENCE.has(failure.xrpcError);
            if (!overtaken || tried === FENCED_TRIES) throw error;
          }
        }
      },
      { idempotent: true },
    );
    return outcomeOf(result);
  };
  return {
    getAll,
    get: (did: Did, collection: string, rkey: string) =>
      getAll(did, [[collection, rkey]]).then((read) =>
        read.ok ? { ok: true as const, value: read.value[0] ?? null } : read,
      ),
    list: (did: Did, collection: string) =>
      pdsCall(
        context(),
        did,
        async (_agent, client) => {
          const space = await findSpace(client, did);
          if (space === undefined) return [];
          const found: { rkey: string; cid: string; value: unknown }[] = [];
          const pages = spaceRecords(client, space, collection);
          for await (const page of pages) {
            for (const { rkey, cid, value } of page) found.push({ rkey: rkey as string, cid: cid as string, value });
          }
          return found;
        },
        { idempotent: true },
      ).then(outcomeOf),
    async put(did: Did, collection: string, rkey: string, record: Readonly<Record<string, unknown>>) {
      const kept = await change(did, { op: "put", collection, rkey, record });
      return kept.ok ? { ok: true as const, value: await recordCid(record) } : kept;
    },
    remove: (did: Did, collection: string, rkey: string) => change(did, { op: "delete", collection, rkey }),
    /**
     * Removes the record if it is still the version `cid`. shortcut: another app, which ends no fence, may write it
     * between that look and the delete, and is not seen; upgrade when the space API takes a swap.
     */
    async removeVersion(did: Did, collection: string, rkey: string, cid: string) {
      const left = await change(did, { op: "delete", collection, rkey }, cid);
      if (!left.ok) return left;
      return { ok: true as const, value: left.value === undefined ? ("removed" as const) : ("changed" as const) };
    },
    /** Has every write of an earlier turn that is still on its way refused, so what is read after this stays so. */
    refuseLate: (did: Did) => change(did),
  };
}

type Upsert = Omit<RecordUpdate, "op"> & { readonly op: "put" };
type Removal = Extract<FenceWrite, { op: "delete" }>;

/** `write` as a batch takes it, when its record is `there` or not. */
function stepsOf(write: Upsert | Removal | undefined, there: boolean): readonly (FenceWrite | RecordUpdate)[] {
  if (write?.op === "put") return [there ? { ...write, op: "update" } : { ...write, op: "create" }];
  return write !== undefined && there ? [write] : [];
}

/**
 * Every record type unset writes in a member's spaces, listed so a bundled build cannot lose one: each of sh.unset
 * (packages/lexicons/lexicons/sh/unset, type "record") and the community's bookmark.
 */
export const UNSET_RECORD_COLLECTIONS: readonly string[] = [
  // First, so a batch still on its way when the account is erased is refused and brings nothing back.
  sh.unset.fence.$type,
  community.lexicon.bookmarks.bookmark.$type,
  sh.unset.actor.page.$type,
  sh.unset.actor.profile.$type,
  sh.unset.actor.style.$type,
  sh.unset.card.$type,
  sh.unset.chat.keyBackup.$type,
  sh.unset.community.joinForm.$type,
  sh.unset.embed.image.$type,
  sh.unset.friendship.request.$type,
  sh.unset.friendship.response.$type,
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
  sh.unset.plugin.value.$type,
  sh.unset.preferences.$type,
];

/**
 * The spaces an erasure empties: the member's own of every type sign-in asks for. A grant that does not reach a type
 * cannot list it, and unset never made one.
 */
export const ERASED_SPACES: readonly ListedSpaceType[] = [
  ...(Object.keys(SPACE_POLICIES) as SpaceType[]),
  ...(ASKS_FOR_PLUGIN_SPACES ? ([PLUGIN_SPACE] as const) : []),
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

/**
 * `client` for listings read for their keys alone: their records are cut out unread, so one nested too deep to parse is
 * deleted like any other. A listing whose values name correspondents never goes through here: one that cannot be read
 * fails the try instead, and nothing it might have named is deleted unseen.
 */
const forKeys = (client: Client, did: Did): Client =>
  memberClient(
    {
      fetchHandler: async (path, init) => {
        const response = await readingAnyDepth(() => client.agent.fetchHandler(path, init));
        if (!response.ok) return response;
        const { status, statusText, headers } = response;
        return new Response(cutBelow(await response.text(), LISTED), { status, statusText, headers });
      },
    },
    did,
  );

/** Each page of the records the member wrote to `collection` in `space`; it throws where the list has no clear end. */
const spacePages = (client: Client, space: string, collection: string) =>
  spaceRecords(client, space, collection, erasureAllowance(), false, true);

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

const keysOf = (page: readonly Json[]) => page.map(({ rkey }) => rkey as string);

async function deleteFromSpace(client: Client, space: string, collection: string, page: readonly Json[]) {
  for (const keys of chunks(keysOf(page))) {
    const writes = keys.map((rkey) => spaceWrite({ op: "delete", collection, rkey }));
    await applyWrites(client, space, writes);
  }
}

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

/** How many inboxes, or of the member's own spaces, are cleared at once. */
const SPACES_AT_ONCE = 8;

/** Whether the PDS said that this sign-in may not do it. */
const isUnpermitted = (error: unknown): boolean => opFailure(error).kind === "scope_missing";

/** The keys of the member's deliveries, which are those of the notices they left, by whose inbox each went to. */
async function noticesLeft(client: Client, did: Did): Promise<ReadonlyMap<string, readonly string[]>> {
  const found = new Map<string, string[]>();
  for (const own of await allSpaces(client, did, PRIVATE_SPACE))
    for await (const page of spacePages(client, own, DELIVERY))
      for (const each of page)
        for (const other of otherIn(DELIVERY, each))
          found.set(other, [...(found.get(other) ?? []), each.rkey as string]);
  return found;
}

/** What clearing the inboxes needs to know, and says, where one keeps something. */
type Keeping = {
  /** What a sign-in asks for today. */
  readonly asked: string;
  /** Resolves once it is on record that something stays; until then nothing that names the inbox is deleted. */
  readonly leaving: () => Promise<void>;
  /** Resolves once it is on record that deleting has begun; nothing is asked to be deleted before. */
  readonly starting: () => Promise<void>;
  readonly left: Set<string>;
};

/**
 * Deletes what the member wrote in `other`'s inbox; false when something of theirs may still be there. The PDS clears it
 * whole or not at all, so one record of another app holds up ours. Then each of ours goes by its key: a request has a
 * fixed one, and a notice that of its delivery. What has no known key cannot be found, since a sign-in cannot list there.
 * Each type today's sign-in may delete is asked for all the same: the PDS checks the permission first, and a record that
 * is not there is deleted already. A refusal of one means this sign-in is older, and is thrown.
 */
async function clearInbox(
  client: Client,
  other: Did,
  asked: string,
  notices: () => Promise<ReadonlyMap<string, readonly string[]>>,
): Promise<boolean> {
  const inbox = spaceOf(other, INBOX);
  try {
    await clearRecords(client, inbox);
    return true;
  } catch (error) {
    if (!isUnpermitted(error)) throw error;
  }
  const left = (await notices()).get(other) ?? ["self"];
  for (const collection of UNSET_RECORD_COLLECTIONS) {
    if (!maySignInDelete(collection, { type: INBOX, authority: other }, asked)) continue;
    const keys = collection === sh.unset.graph.notice.$type ? left : ["self"];
    for (const rkey of keys) await deleteRecord(client, inbox, { collection, rkey });
  }
  return false;
}

/**
 * Deletes what the member wrote into other members' inboxes: of everyone their own graph records name, each such record
 * going once its inbox is clear, and of everyone on their list spaces (followers, friends, the people chosen, and the
 * inbox's barred accounts). Those lists stay as they are, so `before` keeps whose inbox an earlier try cleared: a long
 * list is named again from its start, and only the inboxes left are cleared. The requests and notices are in the
 * member's own repo, so their own PDS deletes them, also when the other person's server is gone. A sign-in may write
 * there and not list (authSpaces.json), so an inbox is cleared whole, unread. `keeping.left` gets each inbox that kept something.
 */
async function clearInboxes(client: Client, did: Did, before: Set<string>, keeping: Keeping): Promise<void> {
  // Read once, when the first inbox keeps something: a delivery goes only after the inbox it names.
  let read: ReturnType<typeof noticesLeft> | undefined;
  const notices = () => (read ??= noticesLeft(client, did));
  const cleared = new Set<string>([did]);
  const clear = async (others: readonly string[], done: ReadonlySet<string> = cleared) => {
    // A key that names no account has no inbox, and must not stop the erasure for good.
    const still = [...new Set(others)].filter(
      (other) => parseDid(other) !== null && !cleared.has(other) && !done.has(other),
    );
    for (let at = 0; at < still.length; at += SPACES_AT_ONCE) {
      const group = still.slice(at, at + SPACES_AT_ONCE);
      await keeping.starting();
      await together(group, async (other) => {
        if (await clearInbox(client, other as Did, keeping.asked, notices)) return;
        await keeping.leaving();
        keeping.left.add(other);
      });
      for (const other of group) {
        cleared.add(other);
        before.add(other);
      }
    }
  };
  for (const own of await allSpaces(client, did, PRIVATE_SPACE)) {
    for (const collection of GRAPH_SIDES) {
      const from = collection === DELIVERY ? client : forKeys(client, did);
      const pages = () => spacePages(from, own, collection);
      const named = (page: readonly Json[]) => page.flatMap((record) => otherIn(collection, record));
      if (KEPT_TO_THE_END.has(collection)) {
        for await (const page of pages()) await clear(named(page), before);
        continue;
      }
      await emptied(pages, async (page) => {
        await clear(named(page));
        await keeping.starting();
        await deleteFromSpace(client, own, collection, page);
      });
    }
  }
  for (const type of Object.keys(SPACE_POLICIES) as SpaceType[]) {
    if (type === PRIVATE_SPACE) continue;
    for (const space of await allSpaces(client, did, type)) {
      const pages = spaceMembers(client, space, erasureAllowance(), true);
      for await (const page of pages)
        await clear(
          (page as Member[]).map((member) => member.did),
          before,
        );
    }
  }
}

/**
 * Does `work` for each at once, and ends when the last has, with the first failure if there was one: a try that has
 * answered must not go on to start the deletion, or to delete, at an inbox that was slower than the one that failed.
 */
async function together<T>(each: readonly T[], work: (one: T) => Promise<void>): Promise<void> {
  const all = each.map(work);
  await Promise.all(all).finally(() => Promise.allSettled(all));
}

/**
 * The collections of ours that have a record of the member's in `space`, those we no longer have included. It throws
 * where the list does not say that it ended. Undefined when it is longer than `mostPages`.
 */
async function oursInSpace(client: Client, space: string, mostPages = Infinity): Promise<string[] | undefined> {
  const found = new Set<string>();
  let pages = 0;
  for await (const page of spaceRecords(client, space, undefined, erasureAllowance(), true, true)) {
    if ((pages += 1) > mostPages) return undefined;
    for (const { collection } of page) if (isOurs(String(collection))) found.add(String(collection));
  }
  return [...found];
}
/** How far an erasure reads to learn what is in a space: past it, asking for each collection takes fewer calls. */
const LOOKED_THROUGH_PAGES = UNSET_RECORD_COLLECTIONS.length;
const OURS = "sh.unset.";
/** Whether we write `collection` in a member's space, or once did: a bookmark there has a community's name, not ours. */
const isOurs = (collection: string) => collection.startsWith(OURS) || UNSET_RECORD_COLLECTIONS.includes(collection);

/** Throws when something is still there that was not refused: it turned up late, so the try is not done. */
function onlyRefused(there: readonly string[], refused: ReadonlySet<string>): void {
  if (there.some((collection) => !refused.has(collection)))
    throw new Error("records turned up after they were deleted");
}

/**
 * Deletes every record Unset wrote on the member's PDS: the requests and notices they left in other members' inboxes
 * (found through their graph records and list spaces, so these go first), each sh.unset.* collection of their public
 * repo, and their own records in each space. Records others left in their inbox stay. Blobs no record names are the
 * PDS's to drop. Only a run that found every listing empty is `ok`; any other leaves less for the next.
 *
 * A sign-in may not delete everything. Where today's (`asked`) may, this one is older: that is `refused`, and stays so
 * until the member signs in again. Where today's may not either, no sign-in changes it: another app made the record, or
 * we did when we still asked for it. That one is left, the rest goes, and the answer counts the places that kept one:
 * a collection in one space or in the public repo, or another person's inbox. A later try cannot find such an inbox once
 * the records that name it are gone, so `leaving` puts on record that something stays before the first of them goes.
 * `starting` is asked once, before the first delete: when it throws nothing goes, and a run that never gets so far, as
 * when the server does not answer, has not begun.
 *
 * Once `stop` aborts, as when the sign-in turn is lost, or the time is up, no further call is sent, whichever step it
 * had reached (pds-call.ts `stop`); one already sent may still be carried out.
 */
export function createMemberRecordsCleanup(
  pdsCall: PdsCall,
  timeoutMs = CLEANUP_MS,
  types = ERASED_SPACES,
  asked = SCOPE,
) {
  /** Whose inboxes a member's earlier tries were done with. In memory: after a restart, or an hour, a try asks again. */
  const earlier = new Map<Did, { readonly at: number; readonly cleared: Set<string> }>();
  return async (
    did: Did,
    stop?: AbortSignal,
    leaving: () => Promise<void> = () => Promise.resolve(),
    starting: () => Promise<void> = () => Promise.resolve(),
    unfinished: Parameters<MemberRecordsPort>[4] = () => undefined,
  ): ReturnType<MemberRecordsPort> => {
    for (const [member, { at }] of earlier) if (at < Date.now() - EARLIER_MS) earlier.delete(member);
    const { cleared } = earlier.get(did) ?? { cleared: new Set<string>() };
    earlier.set(did, { at: Date.now(), cleared });
    const inboxes = new Set<string>();
    let recorded: Promise<void> | undefined;
    let begun: Promise<void> | undefined;
    let finished = 0;
    let hasUnclearEnd = false;
    /** Notes that `error` is a list without a clear end, which pdsCall answers like any other failure. */
    const noted = (error: unknown) => {
      hasUnclearEnd ||= error instanceof UnclearEndError;
      throw error;
    };
    const ctx = context(timeoutMs);
    const deadline = stop === undefined ? ctx.deadline : AbortSignal.any([ctx.deadline, stop]);
    const keeping: Keeping = {
      asked,
      left: inboxes,
      // Neither is a call to the PDS, which `stop` ends by itself; the try has answered by then, and what is put on
      // record about a member could outlast them.
      leaving: async () => {
        deadline.throwIfAborted();
        await (recorded ??= leaving());
      },
      starting: async () => {
        deadline.throwIfAborted();
        await (begun ??= starting());
      },
    };
    const result = await pdsCall(
      { ...ctx, deadline },
      did,
      async (agent, client) => {
        await clearInboxes(client, did, cleared, keeping).catch(noted);
        let left = 0;
        /** Runs `empty` for a collection; one that nobody's sign-in may delete there goes into `refused` instead. */
        const orLeave = async (
          collection: string,
          type: ListedSpaceType | undefined,
          refused: Set<string>,
          empty: () => Promise<void>,
        ) => {
          try {
            await empty();
          } catch (error) {
            const space = type === undefined ? undefined : { type, authority: "self" };
            if (!isUnpermitted(error) || maySignInDelete(collection, space, asked)) throw error;
            refused.add(collection);
            left += 1;
          }
        };
        const publicOnes = async () => {
          const { data } = await agent.com.atproto.repo.describeRepo({ repo: did });
          return data.collections.filter((name) => name.startsWith(OURS));
        };
        const refusedInPublic = new Set<string>();
        for (const collection of await publicOnes()) {
          await orLeave(collection, undefined, refusedInPublic, () =>
            emptied(
              () => publicRecords(forKeys(client, did), collection, undefined, true),
              async (page) => {
                await keeping.starting();
                for (const rkeys of chunks(keysOf(page))) {
                  const writes = rkeys.map((rkey) => ({
                    $type: "com.atproto.repo.applyWrites#delete" as const,
                    collection,
                    rkey,
                  }));
                  await agent.com.atproto.repo.applyWrites({ repo: did, writes });
                }
              },
            ),
          );
        }
        for (const type of types) {
          const emptySpace = async (space: string) => {
            const [tried, refused] = [new Set<string>(), new Set<string>()];
            /** What a list without a clear end threw: what it named goes all the same, and the try is not done. */
            let unclear: UnclearEndError | undefined;
            const asFarAsListed = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
              try {
                return await work();
              } catch (error) {
                if (!(error instanceof UnclearEndError)) throw error;
                unclear ??= error;
                return undefined;
              }
            };
            const empty = async (collection: string) => {
              if (tried.has(collection)) return;
              tried.add(collection);
              await orLeave(collection, type, refused, () =>
                asFarAsListed(() =>
                  emptied(
                    () => spacePages(forKeys(client, did), space, collection),
                    async (page) => {
                      await keeping.starting();
                      await deleteFromSpace(client, space, collection, page);
                    },
                  ),
                ),
              );
            };
            const there = (mostPages?: number) => oursInSpace(forKeys(client, did), space, mostPages);
            // First, so a batch still on its way is refused and brings nothing back.
            await empty(sh.unset.fence.$type);
            const named = await asFarAsListed(() => there(LOOKED_THROUGH_PAGES));
            for (const collection of named ?? UNSET_RECORD_COLLECTIONS) await empty(collection);
            if (named === undefined)
              for (const collection of (await asFarAsListed(there)) ?? []) await empty(collection);
            if (unclear !== undefined) throw unclear;
            onlyRefused((await there()) ?? [], refused);
            finished += 1;
          };
          const spaces = await allSpaces(client, did, type).catch(noted);
          for (let at = 0; at < spaces.length; at += SPACES_AT_ONCE)
            await together(spaces.slice(at, at + SPACES_AT_ONCE), emptySpace).catch(noted);
        }
        onlyRefused(await publicOnes(), refusedInPublic);
        return left;
      },
      { idempotent: true, timeoutMs, stop: deadline },
    );
    if (result.kind === "ok") {
      // Over, whatever had to stay: the member may come back, write to the same people and erase again.
      earlier.delete(did);
      const left = result.value + inboxes.size;
      return left > 0 ? { left } : "ok";
    }
    if (result.kind === "auth_dead") return "session_ended";
    if (result.kind === "scope_missing") return "refused";
    const ended = result.kind === "transient" ? result.code : result.kind;
    const reason = ctx.deadline.aborted ? "time_up" : hasUnclearEnd ? "unclear_end" : ended;
    if (stop?.aborted !== true) unfinished({ reason, count: finished });
    return "failed";
  };
}
