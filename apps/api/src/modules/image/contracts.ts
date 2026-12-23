import type { Did } from "../../shared/identity/index.ts";
import type { Pixels } from "../../shared/records/image.ts";

/** A library image's file, read from its owner's PDS (libs/atproto/public-image.ts). */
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

/**
 * A private card's picture, in the owner's personal space, read with the owner's grant for `viewer`. Anyone but the
 * owner gets it only once the picture check clears it, and `unavailable` when the check cannot answer.
 */
export type PrivateImagesPort = {
  readonly read: (
    did: Did,
    rkey: string,
    cid: string,
    viewer: Did,
  ) => Promise<
    | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels?: Pixels }
    | { readonly ok: false; readonly reason: "not_found" | "unavailable" }
  >;
};

/**
 * A picture on a community tab unset's group host keeps (libs/atproto/group-host/tab-images.ts): from the Public
 * tab for anyone, from another tab for a `viewer` the host lets read it.
 */
export type CommunityImagesPort = (
  group: Did,
  rkey: string,
  cid: string,
  viewer: Did | undefined,
) => ReturnType<LibraryImagesPort["read"]>;

/**
 * An avatar's file from its own server, as it may be shown: WebP without its metadata, and only once the known-abuse
 * screen cleared it for `account` (avatars.ts). `not_found` for one it refused, so the generated avatar shows.
 */
export type ScreenedAvatarPort = (
  bytes: Uint8Array,
  account: Did,
) => Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed" }
>;

/** A community's avatar on unset's group host, and only when its CID is `cid` if given (group-host/group-avatar.ts). */
export type CommunityAvatarsPort = (group: Did, cid: string | undefined) => ReturnType<LibraryImagesPort["read"]>;
