// How the record of a member's private choices is read and changed, whichever section a save is about (preferences.ts,
// notification-settings): over the record as it is stored now, naming only what it changes. Every writer runs this in
// the record's one turn (wiring/preferences-record.ts), or two sections saved at once could lose one.
import type { Did } from "../../shared/identity/index.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";

/** One record in the member's private space, read with its CID and written only over the CID read. */
export type PrivateRecordStore = {
  load(did: Did): Promise<{ ok: true; value: unknown; cid: string | null } | { ok: false; failure: StoreFailure }>;
  saveOver(
    did: Did,
    record: Readonly<Record<string, unknown>>,
    cid: string | null,
  ): Promise<{ ok: true } | { ok: false; failure: StoreFailure | "conflict" }>;
};

export type ReadFailure = "session_ended" | "scope_missing" | "pds_unreachable" | "failed";
export const failureOf = (failure: StoreFailure): ReadFailure =>
  failure === "session_ended" || failure === "scope_missing" || failure === "pds_unreachable" ? failure : "failed";

/** The fields of a stored record, none for anything that is not one. */
export const fieldsOf = (stored: unknown): Readonly<Record<string, unknown>> =>
  typeof stored === "object" && stored !== null && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};

export type RecordChange = {
  /** The record to write over `existing`; null when it already says so, "invalid" when it cannot be written,
   * "conflict" when `existing` is not what the change was chosen over, "unreadable" when it says nothing of what is
   * there, which counts as a server that did not answer. */
  readonly over: (
    existing: unknown,
  ) => Readonly<Record<string, unknown>> | null | "invalid" | "conflict" | "unreadable";
  /** What `existing` says about the choices this changes: another value than at the first read is a conflict. */
  readonly touches: (existing: unknown) => unknown;
};

const TRIES = 3;

/**
 * Makes `change` over the stored record and answers the record as it then is. A record that changed between the read and
 * the write is read again, and refused as a conflict only when the choices this changes are what changed.
 */
export async function changeRecord(
  store: PrivateRecordStore,
  did: Did,
  change: RecordChange,
): Promise<{ ok: true; record: unknown } | { ok: false; reason: ReadFailure | "invalid_request" | "conflict" }> {
  let first: string | undefined;
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const loaded = await store.load(did);
    if (!loaded.ok) return { ok: false, reason: failureOf(loaded.failure) };
    const touched = JSON.stringify(change.touches(loaded.value)) ?? "";
    first ??= touched;
    if (touched !== first) return { ok: false, reason: "conflict" };
    const record = change.over(loaded.value);
    if (record === "conflict") return { ok: false, reason: "conflict" };
    if (record === "unreadable") return { ok: false, reason: "pds_unreachable" };
    if (record === "invalid") return { ok: false, reason: "invalid_request" };
    if (record === null) return { ok: true, record: loaded.value };
    const saved = await store.saveOver(did, record, loaded.cid);
    if (saved.ok) return { ok: true, record };
    if (saved.failure !== "conflict") return { ok: false, reason: failureOf(saved.failure) };
  }
  return { ok: false, reason: "conflict" };
}
