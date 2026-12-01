// One record in the member's own repo, read and written over pdsCall: the profile (profile-record.ts) and each card
// (card-records.ts). A repo without the record answers RecordNotFound (@atproto/api 0.32.7 com.atproto.repo.getRecord,
// RecordNotFoundError), which is not a failure. Values are returned unparsed, as the JSON the PDS sent: the Agent turns a
// blob into a BlobRef class and a link into a CID (@atproto/api 0.32.7 through @atproto/lexicon 0.7.22 jsonToLex), and
// `lexToJson` turns them back, so the owning domain reads and validates the record's JSON (@unset-sh/lexicons fromJson).
// putRecord sends a JSON blob back unchanged (stringifyLex walks a plain object as it is).
// Copied from Undefined6799/unset@60228f5 infrastructure/pds/repo-record.ts; the record pair reader is left out.
import { type Agent, type ComAtprotoRepoApplyWrites, lexToJson } from "@atproto/api";
import type { DocumentWrite } from "../../../domains/profile/page-commit.ts";
import type { Did } from "../../../domains/identity/index.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";

export type RecordAddress = { readonly collection: string; readonly rkey: string };
export type StoredRecord = { readonly value: unknown; readonly cid: string | null };

export type PdsCall = <T>(
  ctx: PdsContext | null,
  did: Did,
  op: (xrpc: Agent) => Promise<T>,
  opts: { readonly idempotent: boolean; readonly timeoutMs?: number },
) => Promise<PdsResult<T>>;

export function isXrpcError(error: unknown, name: string): boolean {
  return typeof error === "object" && error !== null && (error as { error?: unknown }).error === name;
}

export function loadRecord(
  pdsCall: PdsCall,
  ctx: PdsContext | null,
  did: Did,
  at: RecordAddress,
): Promise<PdsResult<StoredRecord | null>> {
  return pdsCall(ctx, did, (agent) => getRecord(agent, did, at), { idempotent: true });
}

async function getRecord(agent: Agent, did: Did, at: RecordAddress): Promise<StoredRecord | null> {
  try {
    const { data } = await agent.com.atproto.repo.getRecord({ repo: did, collection: at.collection, rkey: at.rkey });
    return { value: lexToJson(data.value), cid: data.cid ?? null };
  } catch (error: unknown) {
    if (isXrpcError(error, "RecordNotFound")) return null;
    throw error;
  }
}

export type BuiltRecord<C extends string> =
  { readonly ok: true; readonly record: Readonly<Record<string, unknown>> } | { readonly ok: false; readonly code: C };

export type SaveOutcome<C extends string> =
  /** `rev` is the commit's revision (a TID, so revisions sort by time), absent when the PDS wrote nothing new. */
  | { readonly kind: "saved"; readonly rev?: string }
  | { readonly kind: "refused"; readonly code: C }
  /** The record changed between our read and our write (another tab or client); nothing was written. */
  | { readonly kind: "conflict" };

/**
 * Reads the stored record, lets `build` make the new one from it, and writes it back with `swapRecord` set to the CID
 * it read, so a change made in between is a conflict rather than lost (DA-4: compare-and-swap at the PDS;
 * https://atproto.com/specs/repository and com.atproto.repo.putRecord `swapRecord`, InvalidSwapError in @atproto/api
 * 0.32.7). A first record swaps on null, which the PDS reads as "must not exist yet" (putRecord's swapRecord is
 * nullable: @atproto/api 0.32.7 dist/client/lexicons.js, putRecord `nullable: ['swapRecord']`), so two first saves cannot
 * overwrite each other. The write is not retried (not idempotent).
 */
export async function saveRecord<C extends string>(
  pdsCall: PdsCall,
  ctx: PdsContext | null,
  did: Did,
  at: RecordAddress,
  build: (existing: unknown) => BuiltRecord<C>,
): Promise<PdsResult<SaveOutcome<C>>> {
  const stored = await loadRecord(pdsCall, ctx, did, at);
  if (stored.kind !== "ok") return stored;
  const built = build(stored.value === null ? null : stored.value.value);
  if (!built.ok) return { kind: "ok", value: { kind: "refused", code: built.code } };
  const swap = stored.value?.cid ?? null;
  return pdsCall(
    ctx,
    did,
    async (agent): Promise<SaveOutcome<C>> => {
      try {
        const { data } = await agent.com.atproto.repo.putRecord({
          repo: did,
          collection: at.collection,
          rkey: at.rkey,
          record: { ...built.record },
          swapRecord: swap,
        });
        // A PDS answers no commit when the record was already exactly this (@atproto/pds 0.5.51 putRecord.ts, read
        // for the old app; the commit is optional in @atproto/api 0.32.7's putRecord output).
        return data.commit === undefined ? { kind: "saved" } : { kind: "saved", rev: data.commit.rev };
      } catch (error: unknown) {
        if (isXrpcError(error, "InvalidSwap")) return { kind: "conflict" };
        throw error;
      }
    },
    { idempotent: false },
  );
}

/**
 * The repo's current commit CID (com.atproto.sync.getLatestCommit, @atproto/api 0.32.7). Read before the records a
 * save builds on, so `applyRecordWrites` can swap on it.
 */
export function latestCommit(pdsCall: PdsCall, ctx: PdsContext | null, did: Did): Promise<PdsResult<string>> {
  return pdsCall(
    ctx,
    did,
    async (agent) => {
      const { data } = await agent.com.atproto.sync.getLatestCommit({ did });
      return data.cid;
    },
    { idempotent: true },
  );
}

export type ApplyRecords = readonly { readonly rkey: string; readonly cid: string }[];
export type ApplyOutcome =
  | { readonly kind: "saved"; readonly records: ApplyRecords }
  /** The repo moved past `swapCommit` (InvalidSwap); nothing in the commit was written. */
  | { readonly kind: "conflict" }
  /** The PDS accepted the commit but its results could not be read: it landed, with CIDs unknown. */
  | { readonly kind: "unconfirmed" };

/**
 * One `com.atproto.repo.applyWrites` swapped on the repo commit (@atproto/api 0.32.7: the batch has `swapCommit` and
 * no per-record swap). `swapCommit` is the head read before the records the writes were built from, so any write to
 * the repo since then, from another tab or client, refuses the whole commit with InvalidSwap. The call is not retried.
 */
export function applyRecordWrites(
  pdsCall: PdsCall,
  ctx: PdsContext | null,
  did: Did,
  writes: readonly DocumentWrite[],
  swapCommit: string,
): Promise<PdsResult<ApplyOutcome>> {
  return pdsCall(
    ctx,
    did,
    async (agent): Promise<ApplyOutcome> => {
      try {
        const { data } = await agent.com.atproto.repo.applyWrites({
          repo: did,
          writes: writes.map(applyWrite),
          swapCommit,
        });
        const records = recordsOf(data.results, writes);
        return records === undefined ? { kind: "unconfirmed" } : { kind: "saved", records };
      } catch (error: unknown) {
        if (isXrpcError(error, "InvalidSwap")) return { kind: "conflict" };
        throw error;
      }
    },
    { idempotent: false },
  );
}

function applyWrite(
  write: DocumentWrite,
): ComAtprotoRepoApplyWrites.Create | ComAtprotoRepoApplyWrites.Update | ComAtprotoRepoApplyWrites.Delete {
  if (write.op === "delete") {
    return { $type: "com.atproto.repo.applyWrites#delete", collection: write.collection, rkey: write.rkey };
  }
  const value = { ...write.record };
  if (write.op === "create") {
    return { $type: "com.atproto.repo.applyWrites#create", collection: write.collection, rkey: write.rkey, value };
  }
  return { $type: "com.atproto.repo.applyWrites#update", collection: write.collection, rkey: write.rkey, value };
}

/** Each create's and update's record, in write order. A delete's result (#deleteResult) carries no CID. */
function recordsOf(
  results: ComAtprotoRepoApplyWrites.OutputSchema["results"],
  writes: readonly DocumentWrite[],
): ApplyRecords | undefined {
  if (results === undefined || results.length !== writes.length) return undefined;
  const records: { rkey: string; cid: string }[] = [];
  for (let index = 0; index < writes.length; index += 1) {
    const write = writes[index];
    const result = results[index];
    if (write === undefined || result === undefined) return undefined;
    if (write.op === "delete") continue;
    if (!("cid" in result) || typeof result.cid !== "string" || result.cid === "") return undefined;
    if (!("uri" in result) || typeof result.uri !== "string" || !result.uri.endsWith(`/${write.rkey}`))
      return undefined;
    records.push({ rkey: write.rkey, cid: result.cid });
  }
  return records;
}
