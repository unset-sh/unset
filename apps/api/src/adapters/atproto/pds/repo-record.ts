// One record in the member's own repo, read and written over pdsCall: the profile (profile-record.ts) and each card
// (card-records.ts). A repo without the record answers RecordNotFound (@atproto/api 0.30.3 com.atproto.repo.getRecord,
// RecordNotFoundError), which is not a failure. Values are returned unparsed; the owning domain reads them.
// Copied from Undefined6799/unset@60228f5 infrastructure/pds/repo-record.ts; the record pair reader is left out.
import type { Agent, ComAtprotoRepoApplyWrites } from "@atproto/api";
import type { DocumentWrite } from "@unset-sh/lexicons";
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
    return { value: data.value, cid: data.cid ?? null };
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
 * 0.30.3). A first record swaps on null, which the PDS reads as "must not exist yet" (putRecord's swapRecord is
 * nullable: @atproto/api 0.30.3 dist/client/lexicons.js, putRecord `nullable: ['swapRecord']`), so two first saves cannot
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
        // for the old app; the commit is optional in @atproto/api 0.30.3's putRecord output).
        return data.commit === undefined ? { kind: "saved" } : { kind: "saved", rev: data.commit.rev };
      } catch (error: unknown) {
        if (isXrpcError(error, "InvalidSwap")) return { kind: "conflict" };
        throw error;
      }
    },
    { idempotent: false },
  );
}

export type ReplaceOutcome = { readonly kind: "saved"; readonly cid: string } | { readonly kind: "conflict" };

/**
 * Writes `record` only when the stored CID is still `expected`. A missing record or a different CID is `conflict`
 * and calls no put. Profile and page saves keep `saveRecord`, which swaps on a fresh read.
 */
export async function replaceRecord(
  pdsCall: PdsCall,
  ctx: PdsContext | null,
  did: Did,
  at: RecordAddress,
  expected: string,
  record: Readonly<Record<string, unknown>>,
): Promise<PdsResult<ReplaceOutcome>> {
  const stored = await loadRecord(pdsCall, ctx, did, at);
  if (stored.kind !== "ok") return stored;
  if (stored.value === null || stored.value.cid !== expected) return { kind: "ok", value: { kind: "conflict" } };
  return pdsCall(
    ctx,
    did,
    async (agent): Promise<ReplaceOutcome> => {
      try {
        const { data } = await agent.com.atproto.repo.putRecord({
          repo: did,
          collection: at.collection,
          rkey: at.rkey,
          record: { ...record },
          swapRecord: expected,
        });
        return typeof data.cid === "string" && data.cid !== ""
          ? { kind: "saved", cid: data.cid }
          : { kind: "conflict" };
      } catch (error: unknown) {
        if (isXrpcError(error, "InvalidSwap")) return { kind: "conflict" };
        throw error;
      }
    },
    { idempotent: false },
  );
}

export type ApplyRecords = readonly { readonly rkey: string; readonly cid: string }[];
export type ApplyOutcome = { readonly kind: "saved"; readonly records: ApplyRecords } | { readonly kind: "conflict" };

/**
 * One `com.atproto.repo.applyWrites` (@atproto/api 0.30.3). The `writes` array is the commit: each entry is a whole
 * record, and records that are not listed are unchanged. That revision's update operation has no `swapRecord` (only
 * `putRecord` does, and the batch's `swapCommit` is the repo commit, not the card the editor opened). Callers compare
 * the editor's CID before building the list. `InvalidSwap` still means the commit was refused and nothing in it landed.
 * The call is not retried.
 */
export function applyRecordWrites(
  pdsCall: PdsCall,
  ctx: PdsContext | null,
  did: Did,
  writes: readonly DocumentWrite[],
): Promise<PdsResult<ApplyOutcome>> {
  if (writes.length === 0) return Promise.resolve({ kind: "ok", value: { kind: "saved", records: [] } });
  return pdsCall(
    ctx,
    did,
    async (agent): Promise<ApplyOutcome> => {
      try {
        const { data } = await agent.com.atproto.repo.applyWrites({
          repo: did,
          writes: writes.map(applyWrite),
        });
        const records = recordsOf(data.results, writes);
        if (records === undefined) throw new Error("applyWrites results");
        return { kind: "saved", records };
      } catch (error: unknown) {
        if (isXrpcError(error, "InvalidSwap")) return { kind: "conflict" };
        throw error;
      }
    },
    { idempotent: false },
  );
}

function applyWrite(write: DocumentWrite): ComAtprotoRepoApplyWrites.Create | ComAtprotoRepoApplyWrites.Update {
  const value = { ...write.record };
  if (write.op === "create") {
    return { $type: "com.atproto.repo.applyWrites#create", collection: write.collection, rkey: write.rkey, value };
  }
  return { $type: "com.atproto.repo.applyWrites#update", collection: write.collection, rkey: write.rkey, value };
}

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
    if (!("cid" in result) || typeof result.cid !== "string" || result.cid === "") return undefined;
    if (!("uri" in result) || typeof result.uri !== "string" || !result.uri.endsWith(`/${write.rkey}`)) return undefined;
    records.push({ rkey: write.rkey, cid: result.cid });
  }
  return records;
}
