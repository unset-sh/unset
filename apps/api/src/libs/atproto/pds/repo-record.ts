// One record in the member's own repo, read and written over pdsCall: the profile (profile-record.ts) and each card
// (card-records.ts). A repo without the record answers RecordNotFound, which is not a failure. Values are returned
// unparsed, as the JSON the PDS sent: the client turns links and bytes into objects and `toJson` turns them back, so the
// owning domain reads and validates the record's JSON. putRecord sends a JSON blob back unchanged.
import type { Agent } from "@atproto/api";
import type { Client } from "@atproto/lex-client";
import { toJson } from "@unset-sh/lexicons";
import { com } from "@unset-sh/lexicons/atproto";
import type { DocumentWrite } from "../../../domains/page/page-commit.ts";
import type { Did } from "../../../domains/identity/index.ts";
import type { CallOpts, PdsContext, PdsResult } from "./pds-call.ts";

export type RecordAddress = { readonly collection: string; readonly rkey: string };
export type StoredRecord = { readonly value: unknown; readonly cid: string | null };

/**
 * One operation on the member's PDS, over one session: `client` for public records and files, `xrpc` for what the
 * official client has no typed call for here (spaces, service tokens, reports).
 */
export type PdsOperation<T> = (xrpc: Agent, client: Client) => Promise<T>;

export type PdsCall = <T>(
  ctx: PdsContext | null,
  did: Did,
  op: PdsOperation<T>,
  opts: CallOpts,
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
  return pdsCall(ctx, did, (_xrpc, client) => getRecord(client, did, at), { idempotent: true });
}

async function getRecord(client: Client, did: Did, at: RecordAddress): Promise<StoredRecord | null> {
  try {
    const params = { repo: did, collection: at.collection, rkey: at.rkey } as com.atproto.repo.getRecord.$Params;
    const { body } = await client.xrpc(com.atproto.repo.getRecord, { params });
    return { value: toJson(body.value), cid: body.cid ?? null };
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
 * it read, so a change made in between is a conflict rather than lost. A first record swaps on null, which the PDS
 * reads as "must not exist yet", so two first saves cannot overwrite each other. The write is not retried (not idempotent).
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
  // A record that is there but came without its CID cannot be swapped on, and null would say there is none.
  if (stored.value !== null && stored.value.cid === null) return { kind: "transient", code: "pds_unavailable" };
  const swap = stored.value?.cid ?? null;
  return pdsCall(
    ctx,
    did,
    async (_xrpc, client): Promise<SaveOutcome<C>> => {
      try {
        // Client.putRecord takes no null `swapRecord`.
        const { body } = await client.xrpc(com.atproto.repo.putRecord, {
          body: {
            repo: did,
            collection: at.collection,
            rkey: at.rkey,
            record: { ...built.record },
            swapRecord: swap,
          } as com.atproto.repo.putRecord.$InputBody,
        });
        // A PDS answers no commit when the record was already exactly this.
        return body.commit === undefined ? { kind: "saved" } : { kind: "saved", rev: body.commit.rev };
      } catch (error: unknown) {
        if (isXrpcError(error, "InvalidSwap")) return { kind: "conflict" };
        throw error;
      }
    },
    { idempotent: false },
  );
}

/** The repo's current commit, its CID and revision (com.atproto.sync.getLatestCommit). Read before the records a save builds on, so `applyRecordWrites` can swap on it. */
export function latestCommit(
  pdsCall: PdsCall,
  ctx: PdsContext | null,
  did: Did,
): Promise<PdsResult<{ readonly cid: string; readonly rev: string }>> {
  return pdsCall(
    ctx,
    did,
    async (_xrpc, client) => {
      const params = { did } as unknown as com.atproto.sync.getLatestCommit.$Params;
      const { body } = await client.xrpc(com.atproto.sync.getLatestCommit, { params });
      return { cid: body.cid, rev: body.rev };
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
 * One `com.atproto.repo.applyWrites` swapped on the repo commit (the batch has `swapCommit` and no per-record swap).
 * `swapCommit` is the head read before the records the writes were built from, so any write to the repo since then
 * refuses the whole commit with InvalidSwap. The call is not retried.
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
    async (_xrpc, client): Promise<ApplyOutcome> => {
      try {
        const { body } = await client.xrpc(com.atproto.repo.applyWrites, {
          body: { repo: did, writes: writes.map(applyWrite), swapCommit } as com.atproto.repo.applyWrites.$InputBody,
        });
        const records = recordsOf(body.results, writes);
        return records === undefined ? { kind: "unconfirmed" } : { kind: "saved", records };
      } catch (error: unknown) {
        if (isXrpcError(error, "InvalidSwap")) return { kind: "conflict" };
        throw error;
      }
    },
    { idempotent: false },
  );
}

function applyWrite(write: DocumentWrite) {
  const { collection, rkey } = write;
  if (write.op === "delete") return { $type: "com.atproto.repo.applyWrites#delete", collection, rkey };
  return { $type: `com.atproto.repo.applyWrites#${write.op}`, collection, rkey, value: { ...write.record } };
}

/** Each create's and update's record, in write order. A delete's result (#deleteResult) carries no CID. */
function recordsOf(
  results: com.atproto.repo.applyWrites.$OutputBody["results"],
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
