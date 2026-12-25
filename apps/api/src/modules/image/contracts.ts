import type { Did } from "../../shared/identity/index.ts";
import type { Pixels } from "../../shared/records/image.ts";
import type { Pdq } from "./safety.ts";

/** A PDQ hash as the image worker writes one. */
const PDQ = /^[0-9a-f]{64}$/;

/**
 * `value` when it is what the image worker answers for a picture, and undefined for anything else: one hash, or four with
 * transparency, each with a whole quality from 0 to 100. Fewer would clear a picture nobody hashed as it shows on some
 * background.
 */
export function pictureHashes(value: unknown): readonly Pdq[] | undefined {
  if (!Array.isArray(value) || ![1, 4].includes(value.length)) return undefined;
  const pdqs = value.flatMap((entry: unknown) => {
    const { hash, quality } = (entry ?? {}) as { readonly hash?: unknown; readonly quality?: unknown };
    const usable = typeof hash === "string" && PDQ.test(hash) && Number.isInteger(quality);
    return usable && Number(quality) >= 0 && Number(quality) <= 100 ? [{ hash, quality: Number(quality) }] : [];
  });
  return pdqs.length === value.length ? pdqs : undefined;
}

/** A library image's file, read from its owner's PDS (libs/atproto/public-image.ts). */
export type LibraryImagesPort = {
  readonly read: (
    did: string,
    rkey: string,
    cid: string,
  ) => Promise<
    /** `pixels`: the record's size, given for a library image (not the avatar). */
    | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels?: Pixels }
    | {
        readonly ok: false;
        readonly reason: "not_found" | "unavailable" | "failed";
        /** The very file its record names was read whole, and unset cannot keep it: another try finds the same. */
        readonly unfit?: true;
      }
  >;
  /**
   * The same file as the repo keeps it, its Exif and XMP included, for a move to the member's own space: only so has it
   * the same CID there. Never for an answer to a reader.
   */
  readonly readStored: (did: string, rkey: string, cid: string) => ReturnType<LibraryImagesPort["read"]>;
  /** The picture `did` chose as their avatar, and only when its blob CID is `cid` if one is given. */
  readonly readAvatar: (did: string, cid: string | undefined) => ReturnType<LibraryImagesPort["read"]>;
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

/** What is still asked of a file that was read before anyone is given it: the checks, which may take a while. */
export type ReadPicture = (
  file: Extract<Awaited<ReturnType<LibraryImagesPort["read"]>>, { readonly ok: true }>,
) => ReturnType<LibraryImagesPort["read"]>;

/**
 * A picture on a community tab unset's group host keeps (libs/atproto/group-host/tab-images.ts): from the Public
 * tab for anyone, from another tab for a `viewer` the host lets read it. The host is asked whether they may once more
 * after `screen` answered, and until then nothing of its answer is told. `scope_missing`: they may have the picture, but
 * their sign-in does not let unset ask for its file.
 */
export type CommunityImagesPort = (
  group: Did,
  rkey: string,
  cid: string,
  viewer: Did | undefined,
  screen: ReadPicture,
) => Promise<Awaited<ReturnType<LibraryImagesPort["read"]>> | { readonly ok: false; readonly reason: "scope_missing" }>;

/**
 * A picture's file from its own server, as it may be shown: WebP without its metadata, and only once the known-abuse
 * screen cleared it for `account` (found-pictures.ts). `not_found` for one it refused, `unavailable` for one it had no
 * turn for or failed on. `noTurn`: the worker was busy with others, so the file cost it nothing.
 */
export type FoundPictureScreen = (
  bytes: Uint8Array,
  account: Did,
) => Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "not_found" | "unavailable" | "failed"; readonly noTurn?: true }
>;

/**
 * Whether the data server of `did` may be asked for one of its pictures, told before anything is fetched. `yes`: a
 * member's, by their profile or because they signed in here. `once_active`: a member's too, but nothing here says whether
 * the host they are on now serves them, so the host is asked that first. `owner_only`: not served by its host, so for nobody but
 * its owner. `never`: erased here or being erased, for its owner too. `unknown`: not a member's, so nothing is asked of it; it can be a community on unset's group
 * host. Who may see a picture is another question, answered after this one. Throws when the database cannot answer.
 */
export type PictureServersPort = {
  mayAsk(did: Did): Promise<"yes" | "once_active" | "owner_only" | "never" | "unknown">;
};

/** A community's avatar on unset's group host, and only when its CID is `cid` if given (group-host/group-avatar.ts). */
export type CommunityAvatarsPort = (group: Did, cid: string | undefined) => ReturnType<LibraryImagesPort["read"]>;

/**
 * Where a card's picture was read: `owner`'s repo or personal space, or a tab of the community `owner`, as `viewer` may
 * read it.
 */
export type PictureAt = { readonly owner: Did; readonly rkey: string; readonly cid: string } & (
  { readonly store: "repo" | "space" } | { readonly store: "tab"; readonly viewer: Did | undefined }
);

/** `FoundPictureScreen` for a card's picture, which is screened later when it had no turn (page-pictures.ts). */
export type PagePictureScreen = (bytes: Uint8Array, at: PictureAt) => ReturnType<FoundPictureScreen>;

/** One try counted for `account` this hour, which `giveBack` takes back, or whose share of the hour is used up. */
export type ScreenCounts = {
  readonly start: (account: string) => Promise<{ readonly giveBack: () => Promise<void> } | "account" | "all">;
};

/** A picture file's `fileKey` (found-pictures.ts) and what the image worker answered for it. */
export type FileHashes = { readonly file: string; readonly pdqs: readonly Pdq[] };

/**
 * The hashes of files the known-abuse screen cleared, by `fileKey` (found-pictures.ts), so that no file is hashed twice:
 * they outlast the cache's verdicts, and a new list is asked of them.
 */
export type PictureHashes = {
  readonly get: (file: string) => Promise<readonly Pdq[] | undefined>;
  readonly keep: (file: string, pdqs: readonly Pdq[]) => Promise<void>;
};
