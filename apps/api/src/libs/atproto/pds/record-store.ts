// The profile domain's RecordStore (shared/documents/record-store.ts) for one record in the member's own repo: the PDS call
// (pds-call.ts) for the transport, the record helpers (repo-record.ts) for the read and the compare-and-swap write.
// Each operation gets its own deadline, so a slow PDS answers `pds_unreachable` instead of holding the request; the
// session restored for it is reused for the write.
import type { StoreFailure } from "../../../shared/store-failure.ts";
import type { Did } from "../../../shared/identity/index.ts";
import type { Built, RecordStore } from "../../../shared/documents/record-store.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";
import { loadRecord, type PdsCall, type RecordAddress, saveRecord } from "./repo-record.ts";

/** How long one operation on a record may take, read and write together. */
export const RECORD_OPERATION_MS = 15_000;

/** A context for one operation: its own session memo and a deadline `ms` from now. */
export function operationContext(ms: number): PdsContext {
  return { memo: new Map(), deadline: AbortSignal.timeout(ms), deadlineAt: performance.now() + ms };
}

/** The domain's word for a failed PDS call. */
export function failureOf(result: Exclude<PdsResult<unknown>, { kind: "ok" }>): StoreFailure {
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

export function createRecordStore<R extends Readonly<Record<string, unknown>>>(
  pdsCall: PdsCall,
  at: RecordAddress,
  operationMs = RECORD_OPERATION_MS,
): RecordStore<R> {
  return {
    async load(did) {
      const result = await loadRecord(pdsCall, operationContext(operationMs), did, at);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value?.value ?? null, cid: result.value?.cid ?? null };
    },
    async save<E extends string>(did: Did, build: (existing: unknown, cid: string | null) => Built<R, E>) {
      const result = await saveRecord<E>(pdsCall, operationContext(operationMs), did, at, build);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      const outcome = result.value;
      if (outcome.kind === "conflict") return { ok: false, failure: "conflict" };
      if (outcome.kind === "refused") return { ok: false, code: outcome.code };
      return { ok: true, cid: outcome.cid };
    },
  };
}
