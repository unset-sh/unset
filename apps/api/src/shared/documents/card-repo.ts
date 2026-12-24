// A card in the member's own repo, read with its CID. A save is one applyWrites of the records that changed, swapped on
// the repo commit read before those records.
import type { DocumentWrite } from "./page-commit.ts";
import type { Did } from "../identity/index.ts";
import type { StoredFile } from "../records/image.ts";
import type { StoreFailure } from "../store-failure.ts";

export type CardLoad =
  | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
  | { readonly ok: false; readonly failure: StoreFailure | "not_found" };

/** One stored record of a collection, as the PDS lists it. */
export type ListedRecord = { readonly rkey: string; readonly cid: string; readonly value: unknown };

export type ApplyRecords = readonly { readonly rkey: string; readonly cid: string }[];

/** When the reader stops waiting: past it nothing more is asked, not even the rest of a listing. */
export type ReadUntil = {
  readonly deadline: AbortSignal;
  /** When `deadline` fires, on `performance.now()`'s clock. */
  readonly deadlineAt: number;
};

export type CardRepo = {
  /**
   * The repo's current commit: its CID, which a save reads before the page and cards it builds on, and in the public
   * repo its revision (a TID, so revisions sort by time).
   */
  latestCommit(
    did: Did,
  ): Promise<
    | { readonly ok: true; readonly cid: string; readonly rev?: string }
    | { readonly ok: false; readonly failure: StoreFailure }
  >;
  loadPage(
    did: Did,
    until?: ReadUntil,
  ): Promise<
    | { readonly ok: true; readonly value: unknown; readonly cid?: string | null }
    | { readonly ok: false; readonly failure: StoreFailure }
  >;
  loadCard(did: Did, rkey: string): Promise<CardLoad>;
  /**
   * Every record of `collection`, or a failure when that is too much to read; none when the store does not exist yet.
   * `clearEnd`: also a failure when the list does not say that it ended, for a caller that deletes by what is not listed.
   */
  listRecords(
    did: Did,
    collection: string,
    until?: ReadUntil,
    clearEnd?: boolean,
  ): Promise<
    | { readonly ok: true; readonly records: readonly ListedRecord[] }
    | { readonly ok: false; readonly failure: StoreFailure }
  >;
  /** The next sh.unset.card or sh.unset.embed.image record key, a TID. */
  allocateRkey(): string;
  /**
   * A picture's WebP file sent to the store; a record must still use it. `image_limit`: the store takes no more pictures
   * for now, or none this large (a community's group host).
   */
  uploadPicture(
    did: Did,
    webp: Uint8Array,
  ): Promise<
    | { readonly ok: true; readonly file: StoredFile }
    | { readonly ok: false; readonly failure: StoreFailure }
    | { readonly ok: false; readonly code: "image_limit" }
  >;
  /** The CID the PDS gives `record` (its JSON form) when it stores it: a strong ref can name it in the same commit. */
  recordCid(record: Readonly<Record<string, unknown>>): Promise<string>;
  /**
   * One commit, refused unless the repo is still at `swapCommit`. `records` holds each create's and update's new CID in
   * write order. `conflict`: the repo moved on, nothing written. `unconfirmed`: the commit may have landed (timeout,
   * server error, unreadable result).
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

/** The same over one of the member's spaces. */
export type SpaceCardRepo = CardRepo & {
  /** The space's revision, which every commit to it changes, whoever made it; `none` for a space that is not there. */
  revision(
    did: Did,
    until?: ReadUntil,
  ): Promise<{ readonly ok: true; readonly rev: string } | { readonly ok: false; readonly failure: StoreFailure }>;
  /**
   * Has every batch to the space that is still on its way refused, so what is read there after this stays so. False when
   * that is not certain. A space that is not there has none.
   */
  refuseLate(did: Did): Promise<boolean>;
  /** Runs `reads`, looking up where the space is only once for all of them. */
  asOne<T>(reads: () => Promise<T>): Promise<T>;
};
