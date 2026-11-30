// A card in the member's own repo, read with its CID. A save is one applyWrites of the records that changed.
import type { DocumentWrite } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "./store.ts";

export type CardLoad =
  | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
  | { readonly ok: false; readonly failure: StoreFailure | "not_found" };

export type ApplyRecords = readonly { readonly rkey: string; readonly cid: string }[];

export type CardRepo = {
  loadPage(
    did: Did,
  ): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: StoreFailure }>;
  loadCard(did: Did, rkey: string): Promise<CardLoad>;
  /** The next sh.unset.card record key, a TID. */
  allocateRkey(): string;
  /**
   * One commit. `records` lines up with `writes`: each create and update answers its new CID.
   * `conflict` is the repo refusing the commit; nothing in it was written.
   */
  applyWrites(
    did: Did,
    writes: readonly DocumentWrite[],
  ): Promise<
    { readonly ok: true; readonly records: ApplyRecords } | { readonly ok: false; readonly failure: StoreFailure | "conflict" }
  >;
};
