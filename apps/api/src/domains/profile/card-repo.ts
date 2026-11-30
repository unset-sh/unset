// A card in the member's own repo, read with its CID and replaced only when that CID is still current.
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "./store.ts";

export type CardLoad =
  | { readonly ok: true; readonly value: unknown; readonly cid: string | null }
  | { readonly ok: false; readonly failure: StoreFailure | "not_found" };

export type CardRepo = {
  loadPage(
    did: Did,
  ): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: StoreFailure }>;
  loadCard(did: Did, rkey: string): Promise<CardLoad>;
  replaceCard(
    did: Did,
    rkey: string,
    expected: string,
    record: Readonly<Record<string, unknown>>,
  ): Promise<
    { readonly ok: true; readonly cid: string } | { readonly ok: false; readonly failure: StoreFailure | "conflict" }
  >;
};
