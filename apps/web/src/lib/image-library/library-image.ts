// Where web serves a library image's file: /images/<did>/<rkey>/<cid>, the address of the sh.unset.embed.image record
// version an image use names (sh.unset.embed.defs#imageRef): a card's picture, a gallery's or the avatar. The route (src/routes/images) reads the file
// through backend, which checks it is that very WebP file; a card draws it with `libraryImageUrl`.

/** A library image's file: its owner's DID, the record key and that record version's CID. */
export type LibraryImageAddress = { readonly did: string; readonly rkey: string; readonly cid: string };

const COLLECTION = "sh.unset.embed.image";
// The shapes backend's route accepts (apps/api/src/modules/images/model.ts `LibraryImageParams`).
export const DID = /^did:[a-z]+:[A-Za-z0-9._:%-]+$/;
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;
export const CID = /^b[a-z2-7]{7,255}$/;

/** The address when each part has its shape, or undefined. */
export function libraryImageAddress(did: string, rkey: string, cid: string): LibraryImageAddress | undefined {
  // "." and ".." are no record key, and a URL path would fold them away.
  if (did.length > 2048 || !DID.test(did) || !RKEY.test(rkey) || rkey === "." || rkey === ".." || !CID.test(cid)) {
    return undefined;
  }
  return { did, rkey, cid };
}

/**
 * The URL of an image use's file: `at://<did>/sh.unset.embed.image/<rkey>` and the record's CID, where `did` is `owner`,
 * the profile the card is on. Undefined for a reference naming anything else, which a card shows as a missing picture:
 * a card another client wrote may name any record. DIDs are compared exactly, as they are case-sensitive.
 */
export function libraryImageUrl(
  image: { readonly uri: string; readonly cid: string },
  owner: string,
): string | undefined {
  if (!image.uri.startsWith("at://") || /[?#]/.test(image.uri)) return undefined;
  const [did = "", collection, rkey = "", ...rest] = image.uri.slice("at://".length).split("/");
  if (did !== owner || collection !== COLLECTION || rest.length !== 0) return undefined;
  const address = libraryImageAddress(did, rkey, image.cid);
  if (address === undefined) return undefined;
  return `/images/${encodeURIComponent(address.did)}/${address.rkey}/${address.cid}`;
}

/** Where a card's image use is drawn from: a library image of `owner`'s, by its URL. A draft (the CSP allows no blob: image) and any other reference have none and show a placeholder. */
export const drawingOf = (
  use: { readonly image: { readonly uri: string; readonly cid: string } } | { readonly draft: string },
  owner: string,
): string | undefined => ("image" in use ? libraryImageUrl(use.image, owner) : undefined);
