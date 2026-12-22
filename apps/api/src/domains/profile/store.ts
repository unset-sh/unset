// The port to one record in the member's own repo (src/libs/atproto/pds implements it over their OAuth session):
// read it, and write it back only if it has not changed since the read. The profile and the main page are each one.
import type { StoreFailure } from "../../shared/store-failure.ts";
import type { Did } from "../identity/index.ts";

/** The record to write, or why the stored one is not written back. */
export type Built<R, E extends string> =
  { readonly ok: true; readonly record: R } | { readonly ok: false; readonly code: E };

export type RecordStore<R, E extends string> = {
  /** The stored record's value, or null when the member has none. */
  load(
    did: Did,
  ): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: StoreFailure }>;
  /**
   * Reads the record, builds the new one from it and writes it back only if it has not changed since (compare-and-swap
   * at the PDS).
   */
  save(
    did: Did,
    build: (existing: unknown) => Built<R, E>,
  ): Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly failure: StoreFailure | "conflict" }
    | { readonly ok: false; readonly code: E }
  >;
};
