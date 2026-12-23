// The port to one record in the member's own repo (src/libs/atproto/pds implements it over their OAuth session):
// read it, and write it back only if it has not changed since the read. The profile and the main page are each one.
import type { Did } from "../identity/index.ts";

/** Why the member's repo could not be read or written. */
export type StoreFailure =
  /** The PDS could not be reached in time, or answered a server error. */
  | "pds_unreachable"
  /** The member's grant is gone (revoked or refresh failed), and with it every session on it. */
  | "session_ended"
  /** The grant does not cover the record's collection. */
  | "scope_missing"
  /** The PDS refused the call for another reason. */
  | "failed";

/** The record to write, or why the stored one is not written back. */
export type Built<R, E extends string> =
  { readonly ok: true; readonly record: R } | { readonly ok: false; readonly code: E };

export type RecordStore<R, E extends string> = {
  /** The stored record's value and version, both null when the member has none. */
  load(
    did: Did,
  ): Promise<
    | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
    | { readonly ok: false; readonly failure: StoreFailure }
  >;
  /**
   * Reads the record, builds the new one from it and writes it back only if it has not changed since (compare-and-swap
   * at the PDS). `build` is given its version too; the answer holds the one written.
   */
  save(
    did: Did,
    build: (existing: unknown, cid: string | null) => Built<R, E>,
  ): Promise<
    | { readonly ok: true; readonly cid: string }
    | { readonly ok: false; readonly failure: StoreFailure | "conflict" }
    | { readonly ok: false; readonly code: E }
  >;
};
