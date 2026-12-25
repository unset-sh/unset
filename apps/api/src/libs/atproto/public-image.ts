// A library image's file for any reader, with no session: the DID's PDS from its document (identity.ts), then com.atproto.repo.getRecord at the version the use names and
// com.atproto.sync.getBlob for its file. Only a file the record names, in WebP, within the lexicon's size, is answered
// (shared/records/image.ts isRecordFile), without its Exif or XMP: another app may have written the file with them.
import { blobCid, bytesMatchCid } from "@unset-sh/lexicons";
import { stripMetadata } from "@unset-sh/picture-metadata";
import { LARGEST_PICTURE_BYTES } from "@unset-sh/server-kit";
import { IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { isRecordFile, parseImageRecord } from "../../shared/records/image.ts";
import type { FoundPictureScreen } from "../../modules/image/contracts.ts";
import { chosenAvatar, PROFILE_COLLECTION, profileIn } from "../../shared/records/profile.ts";
import { MAIN_PAGE } from "../../shared/documents/visibility.ts";
import { parseDid } from "../../shared/identity/index.ts";
import type { Fetch } from "../egress/library-fetch.ts";
import { boundAtprotoFetch, boundFileFetch } from "./bounded-fetch.ts";
import type { Identity } from "./identity.ts";
import { identityFailure } from "./public-profile.ts";
import { type PublicReadFailure, readPublicBlob, readPublicRecord } from "./pds/public-record.ts";

export type PublicImageResult =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly pixels?: { width: number; height: number } }
  | (PublicReadFailure & {
      /**
       * The server gave the very file the record's CID names, and it is none unset can keep: no WebP, or too large.
       * Anything else is not known to be the file but may be the server's mistake, which it can put right: bytes the CID
       * does not name, and an answer longer than the record can say (its lexicon ends at LARGEST_PICTURE_BYTES).
       */
      readonly unfit?: true;
    });

export type PublicImageOptions = {
  /** The guarded fetch for the record (bounded to 1 MiB here, as every atproto response). */
  readonly fetch: Fetch;
  /** The guarded fetch for the file, whose response cap is the lexicon's largest file. */
  readonly fileFetch: Fetch;
  readonly identity: Pick<Identity, "pdsOf">;
  /** What of an avatar's file may be shown, as WebP. */
  readonly avatar: FoundPictureScreen;
};

export function createPublicImages(options: PublicImageOptions) {
  const fetch = boundAtprotoFetch(options.fetch);
  const fileFetch = boundFileFetch(options.fileFetch);
  const serviceOf = async (did: string): Promise<URL | PublicReadFailure> => {
    const parsed = parseDid(did);
    if (parsed === null) return { ok: false, reason: "not_found" };
    try {
      return await options.identity.pdsOf(parsed);
    } catch (error) {
      return { ok: false, reason: identityFailure(error) };
    }
  };

  /**
   * The file of `did`'s image record `rkey` at version `cid`, as it is kept and as readers are given it. A newer version of
   * the record is not_found.
   */
  const readBoth = async (
    did: string,
    rkey: string,
    cid: string,
  ): Promise<
    | (Extract<PublicImageResult, { ok: true }> & { readonly stored: Uint8Array })
    | Extract<PublicImageResult, { ok: false }>
  > => {
    const service = await serviceOf(did);
    if (!(service instanceof URL)) return service;
    const stored = await readPublicRecord(fetch, service, did, IMAGE_COLLECTION, rkey, cid);
    if (!stored.ok) return stored;
    if (stored.cid !== cid) return { ok: false, reason: "not_found" };
    const parsed = parseImageRecord(stored.value);
    if (!parsed.ok) return { ok: false, reason: "not_found" };
    const file = await readPublicBlob(fileFetch, service, did, blobCid(parsed.record.image));
    if (!file.ok) return file;
    if (!(await bytesMatchCid(blobCid(parsed.record.image), file.bytes))) return { ok: false, reason: "failed" };
    const stripped = (await isRecordFile(parsed.record, file.bytes)) ? stripMetadata(file.bytes) : undefined;
    return stripped?.ok
      ? { ok: true, stored: file.bytes, bytes: stripped.bytes, pixels: parsed.record.aspectRatio }
      : { ok: false, reason: "failed", unfit: true };
  };

  return {
    read: async (did: string, rkey: string, cid: string): Promise<PublicImageResult> => {
      const file = await readBoth(did, rkey, cid);
      if (!file.ok) return file;
      const { stored: _stored, ...served } = file;
      return served;
    },
    /** The file with its Exif and XMP, for the member's own space, where it is to have the same CID. */
    readStored: async (did: string, rkey: string, cid: string): Promise<PublicImageResult> => {
      const file = await readBoth(did, rkey, cid);
      if (!file.ok) return file;
      const { stored, ...served } = file;
      return { ...served, bytes: stored };
    },

    /**
     * The picture `did` chose as their avatar (profile.ts `chosenAvatar`), only when its blob CID is `expected` if
     * given: within the lexicon's `avatar.maxSize`, the very file its CID names, screened and served as WebP. A generated avatar, or another picture than `expected`, is not_found.
     */
    readAvatar: async (did: string, expected: string | undefined): Promise<PublicImageResult> => {
      const parsed = parseDid(did);
      if (parsed === null) return { ok: false, reason: "not_found" };
      const service = await serviceOf(did);
      if (!(service instanceof URL)) return service;
      const stored = await readPublicRecord(fetch, service, did, PROFILE_COLLECTION, MAIN_PAGE);
      if (!stored.ok) return stored;
      const cid = chosenAvatar(profileIn(stored.value));
      if (cid === undefined || (expected !== undefined && cid !== expected)) return { ok: false, reason: "not_found" };
      const file = await readPublicBlob(fileFetch, service, did, cid);
      if (!file.ok) return file;
      const { bytes } = file;
      if (bytes.length > LARGEST_PICTURE_BYTES || !(await bytesMatchCid(cid, bytes)))
        return { ok: false, reason: "failed" };
      return options.avatar(bytes, parsed);
    },
  };
}
