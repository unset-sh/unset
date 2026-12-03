// A card in the member's own repo, read with its CID. A save is one applyWrites of the records that changed, swapped on
// the repo commit read before those records.
import type { DocumentWrite } from "./page-commit.ts";
import type { Did } from "../identity/index.ts";
import type { StoredFile } from "../image/image.ts";
import type { StoreFailure } from "./store.ts";

export type CardLoad =
  | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
  | { readonly ok: false; readonly failure: StoreFailure | "not_found" };

/** One stored record of a collection, as the PDS lists it. */
export type ListedRecord = { readonly rkey: string; readonly cid: string; readonly value: unknown };

/** shortcut: a listing stops after this many records; page through further when a member can hold more. */
export const MAX_LISTED = 1000;

export type ApplyRecords = readonly { readonly rkey: string; readonly cid: string }[];

export type CardRepo = {
  /** The repo's current commit CID. A save reads it before the page and cards it builds on. */
  latestCommit(
    did: Did,
  ): Promise<{ readonly ok: true; readonly cid: string } | { readonly ok: false; readonly failure: StoreFailure }>;
  loadPage(
    did: Did,
  ): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: StoreFailure }>;
  loadCard(did: Did, rkey: string): Promise<CardLoad>;
  /** Every record of `collection`, up to MAX_LISTED; none when the store does not exist yet. */
  listRecords(
    did: Did,
    collection: string,
  ): Promise<
    | { readonly ok: true; readonly records: readonly ListedRecord[] }
    | { readonly ok: false; readonly failure: StoreFailure }
  >;
  /** The next sh.unset.card or sh.unset.embed.image record key, a TID. */
  allocateRkey(): string;
  /** A picture's WebP file sent to the member's PDS; a record must still use it. */
  uploadPicture(
    did: Did,
    webp: Uint8Array,
  ): Promise<{ readonly ok: true; readonly file: StoredFile } | { readonly ok: false; readonly failure: StoreFailure }>;
  /** The CID the PDS gives `record` (its JSON form) when it stores it: a strong ref can name it in the same commit. */
  recordCid(record: Readonly<Record<string, unknown>>): Promise<string>;
  /**
   * One commit, refused unless the repo is still at `swapCommit`. `records` holds each create's and update's new
   * CID, in write order; a delete answers none. `conflict` is the repo having moved on; nothing was written. `unconfirmed` is a commit
   * that may have landed: a timeout, a server error, or results that could not be read. Any other failure wrote nothing.
   */
  applyWrites(
    did: Did,
    writes: readonly DocumentWrite[],
    swapCommit: string,
  ): Promise<
    | { readonly ok: true; readonly records: ApplyRecords }
    | { readonly ok: false; readonly failure: StoreFailure | "conflict" | "unconfirmed" }
  >;
};
