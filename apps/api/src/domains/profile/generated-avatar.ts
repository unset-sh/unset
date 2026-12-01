// The member's generated avatar (ascii-framed-v1, drawn from their DID; packages/avatar) kept in their own profile
// record: four PNG pictures in `generatedAvatar`, and the dark circle in `avatar` when the member has no picture
// (Alex, 2026-12-01; packages/lexicons sh.unset.actor.profile#generatedAvatar). Drawing and uploading are ports
// (src/adapters/avatar, src/adapters/atproto/pds/blob-upload.ts). The pictures are uploaded before the profile's
// compare-and-swap save, which only names them; any failure leaves the save without them and says why in one word.
import { fromJson, sh } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import type { StoreFailure } from "./store.ts";

/** The lexicon's known value for how the pictures were drawn. */
export const AVATAR_SCHEME = "ascii-framed-v1";

/** The four pictures, by the lexicon's field names: both shapes, both themes. */
type Picture = "circleDark" | "circleLight" | "squareDark" | "squareLight";
export type Pictures<T> = { readonly [P in Picture]: T };

/** A blob as a record's JSON names it (https://atproto.com/specs/data-model, "blob"). */
export type StoredBlob = {
  readonly $type: "blob";
  readonly ref: { readonly $link: string };
  readonly mimeType: string;
  readonly size: number;
};

/** `generatedAvatar` as the record holds it. */
export type GeneratedAvatar = { readonly scheme: typeof AVATAR_SCHEME } & Pictures<StoredBlob>;

/** Why a save went ahead without the generated avatar: a store failure of the upload, or one of these. */
export type AvatarSkip = StoreFailure | "draw_failed" | "blob_invalid";

export type AvatarPorts = {
  /** The DID's avatar drawn as four PNGs, or null when it could not be drawn. Never throws. */
  readonly draw: (did: Did) => Promise<Pictures<Uint8Array> | null>;
  /** Uploads the four PNGs to the member's repo as blobs. Never throws. */
  readonly upload: (
    did: Did,
    pictures: Pictures<Uint8Array>,
  ) => Promise<
    { readonly ok: true; readonly blobs: Pictures<StoredBlob> } | { readonly ok: false; readonly failure: StoreFailure }
  >;
  /** Told why a save goes ahead without the avatar. It names no member. */
  readonly skipped: (reason: AvatarSkip) => void;
};

/**
 * Whether the lexicon takes `avatar` as `generatedAvatar`: each picture a PNG blob within its size limit, checked by
 * the generated validator, so blobs the PDS described otherwise are never named in the record.
 */
function valid(avatar: GeneratedAvatar): boolean {
  const record = { $type: sh.unset.actor.profile.$nsid, generatedAvatar: avatar };
  try {
    return sh.unset.actor.profile.$safeParse(fromJson(record)).success;
  } catch {
    // fromJson throws on a link that is not a CID.
    return false;
  }
}

/** Draws the member's avatar and uploads its pictures, or undefined when either fails (`skipped` hears why). */
export async function uploadGeneratedAvatar(ports: AvatarPorts, did: Did): Promise<GeneratedAvatar | undefined> {
  const drawn = await ports.draw(did);
  if (drawn === null) return skip(ports, "draw_failed");
  const uploaded = await ports.upload(did, drawn);
  if (!uploaded.ok) return skip(ports, uploaded.failure);
  const avatar: GeneratedAvatar = { scheme: AVATAR_SCHEME, ...uploaded.blobs };
  return valid(avatar) ? avatar : skip(ports, "blob_invalid");
}

function skip(ports: AvatarPorts, reason: AvatarSkip): undefined {
  ports.skipped(reason);
  return undefined;
}
