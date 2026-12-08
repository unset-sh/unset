import type { Did } from "../../domains/identity/index.ts";
import type { Pixels } from "../../domains/image/image.ts";

/** A library image's file, read from its owner's PDS (adapters/atproto/public-image.ts). */
export type LibraryImagesPort = {
  read(
    did: string,
    rkey: string,
    cid: string,
  ): Promise<
    /** `pixels`: the record's size, given for a library image (not the avatar). */
    | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels?: Pixels }
    | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" }
  >;
  /** The picture `did` chose as their avatar, and only when its blob CID is `cid` if one is given. */
  readAvatar(did: string, cid: string | undefined): ReturnType<LibraryImagesPort["read"]>;
};

/** A private card's picture, in the owner's personal space, read with the owner's grant. */
export type PrivateImagesPort = {
  read(
    did: Did,
    rkey: string,
    cid: string,
  ): Promise<
    | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels?: Pixels }
    | { readonly ok: false; readonly reason: "not_found" }
  >;
};
