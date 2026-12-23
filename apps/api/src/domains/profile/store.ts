// The port to one record in the member's own repo (src/libs/atproto/pds implements it over their OAuth session):
// read it, and write it back only if it has not changed since the read. The profile and the main page are each one.
import { isDeepStrictEqual } from "node:util";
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

/** `F` is why the record's host could not be read or written; a community's record adds the group host's own reasons. */
export type RecordStore<R, F extends string = StoreFailure> = {
  /** The stored record's value and version, both null when the member has none. */
  load(
    did: Did,
  ): Promise<
    | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
    | { readonly ok: false; readonly failure: F }
  >;
  /**
   * Reads the record, builds the new one from it and writes it back only if it has not changed since (compare-and-swap
   * at the PDS). `build` is given its version too; the answer holds the one written.
   */
  save<E extends string>(
    did: Did,
    build: (existing: unknown, cid: string | null) => Built<R, E>,
  ): Promise<
    | { readonly ok: true; readonly cid: string }
    | { readonly ok: false; readonly failure: F | "conflict" }
    | { readonly ok: false; readonly code: E }
  >;
};

type StoredFields = Readonly<Record<string, unknown>>;

/**
 * `store` for a record the member edits on a page they opened earlier. A version is the record's CID, empty while there
 * is no record, as a card's is. An edit names the version it was chosen over, so one made on a page opened before
 * another tab or app changed the record is a conflict, not a silent overwrite.
 */
export function createVersionedRecord<R extends StoredFields, F extends string = StoreFailure>(
  store: RecordStore<R, F>,
) {
  return {
    async load(
      did: Did,
    ): Promise<
      | { readonly ok: true; readonly value: unknown; readonly cid: string }
      | { readonly ok: false; readonly failure: F | "pds_unreachable" }
    > {
      const loaded = await store.load(did);
      if (!loaded.ok) return loaded;
      const cid = versionOf(loaded.value, loaded.cid);
      // Without its version no edit of it could be told from an old one.
      return cid === null ? { ok: false, failure: "pds_unreachable" } : { ok: true, value: loaded.value, cid };
    },

    /** Writes what `build` makes of the record, if it is still version `cid`; `fields` are the ones the edit sets. */
    async save(
      did: Did,
      { cid, fields }: { readonly cid: string; readonly fields: readonly string[] },
      build: (existing: unknown) => R,
    ): Promise<
      | { readonly ok: true; readonly value: unknown; readonly cid: string }
      | { readonly ok: false; readonly failure: F | "conflict" }
    > {
      let held: { readonly value: unknown; readonly cid: string } = { value: null, cid };
      const saved = await store.save<"conflict" | "held">(did, (existing, stored) => {
        const version = versionOf(existing, stored);
        const record = build(existing);
        if (version === cid) {
          held = { value: record, cid };
          return { ok: true, record };
        }
        // The record already holds the choice, as when a save's answer was lost and it is sent again.
        if (version === null || !sameFields(existing, record, fields)) return { ok: false, code: "conflict" };
        held = { value: existing, cid: version };
        return { ok: false, code: "held" };
      });
      if (saved.ok) return { ok: true, value: held.value, cid: saved.cid };
      if ("failure" in saved) return saved;
      return saved.code === "held" ? { ok: true, ...held } : { ok: false, failure: saved.code };
    },
  };
}

const sameFields = (existing: unknown, record: StoredFields, fields: readonly string[]) =>
  typeof existing === "object" &&
  existing !== null &&
  fields.every((field) => isDeepStrictEqual((existing as StoredFields)[field], record[field]));

/** Null when a record came without its CID. */
const versionOf = (value: unknown, cid: string | null) => (value === null ? "" : cid);
