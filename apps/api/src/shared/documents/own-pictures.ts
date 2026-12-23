// A picture of the member's own that a save names though its card does not list it: an editor's Undo, or old words saved
// again. It is used as if chosen from their library: from the store the card is in, or copied there from the other one.
// moveLoosePictures (modules/page/loose-pictures.ts) keeps a picture under its own key, so its address still finds it.
import { blobCid, bytesMatchCid } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import { parseImageRecord } from "../records/image.ts";
import type { StoreFailure } from "../store-failure.ts";
import { imageUri } from "./card-pictures.ts";
import type { CardRepo, ListedRecord } from "./card-repo.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "./page-commit.ts";

/** The member's other store, which may have a picture the card's own store does not. */
export type OtherPictures = {
  readonly listRecords: CardRepo["listRecords"];
  /** A picture's file; undefined when it cannot be read. */
  readonly read: (did: Did, rkey: string, cid: string) => Promise<Uint8Array | undefined>;
  /** Whether the member is deleting the picture of this file (narrowing.ts), so that no card may take it up again. */
  readonly deleting: (did: Did, file: string) => Promise<boolean>;
};

/** A picture a draft names: its address and the version the editor had. Without that nobody knows which one is meant. */
export type NamedPicture = { readonly uri: string; readonly cid?: string };
type Ref = { readonly uri: string; readonly cid: string };
/** A library image to create in the card's commit, and the CID the card names it by. */
export type NewPicture = { readonly write: DocumentWrite; readonly cid: string };

const fileOf = (record: ListedRecord): string | undefined => {
  const parsed = parseImageRecord(record.value);
  return parsed.ok ? blobCid(parsed.record.image) : undefined;
};

/** Whether a server stored `bytes`, read for the picture of `file`, as they were sent: as that file, or as its cleaned one. */
export const isSent = async (stored: string, file: string, bytes: Uint8Array): Promise<boolean> =>
  stored === file || (await bytesMatchCid(stored, bytes));

/**
 * Those of `named` that are the member's own, each as a card in `repo` names it, and the records to create for that.
 * One that is left out is not theirs, is gone or being deleted, or is not known to be the version the editor had: the save
 * refuses it. Another picture may have its address by now, and the member never chose that one for this card.
 */
export async function takeOwnPictures(
  repo: CardRepo,
  did: Did,
  named: readonly NamedPicture[],
  other?: OtherPictures,
): Promise<
  | { readonly ok: true; readonly refs: readonly Ref[]; readonly images: readonly NewPicture[] }
  | { readonly ok: false; readonly failure: StoreFailure }
> {
  const refs: Ref[] = [];
  const images: NewPicture[] = [];
  const prefix = imageUri(did, "");
  const own = new Map(named.filter(({ uri }) => uri.startsWith(prefix)).map((each) => [each.uri, each.cid]));
  if (own.size === 0) return { ok: true, refs, images };
  const here = await repo.listRecords(did, IMAGE_COLLECTION);
  if (!here.ok) return here;
  let there: Awaited<ReturnType<CardRepo["listRecords"]>> | undefined;
  for (const [uri, cid] of own) {
    if (cid === undefined) continue;
    const isIt = (record: ListedRecord) => imageUri(did, record.rkey) === uri;
    let found = here.records.find(isIt);
    const inPlace = found !== undefined;
    if (found === undefined && other !== undefined) {
      there ??= await other.listRecords(did, IMAGE_COLLECTION);
      // Without permission for the space nothing was kept there either.
      if (!there.ok && there.failure !== "scope_missing") return there;
      // Kept under another key when a different picture had its own there. A CID names what the record says, its file too.
      const versions = there.ok ? there.records.filter((record) => record.cid === cid) : [];
      found = versions.find(isIt) ?? versions[0];
    }
    const file = found === undefined ? undefined : fileOf(found);
    if (found === undefined || file === undefined || cid !== found.cid) continue;
    if ((await other?.deleting(did, file)) === true) continue;
    if (!inPlace) {
      const bytes = await other?.read(did, found.rkey, found.cid);
      const sent = bytes === undefined ? undefined : await repo.uploadPicture(did, bytes);
      if (sent?.ok !== true) {
        return { ok: false, failure: sent !== undefined && "failure" in sent ? sent.failure : "pds_unreachable" };
      }
      // The file as it is kept, or without its metadata (`PictureFiles`), but never one the server made of it.
      if (bytes === undefined || !(await isSent(sent.file.ref.$link, file, bytes))) continue;
      const record = { ...(found.value as Readonly<Record<string, unknown>>), image: sent.file };
      const copied = await repo.recordCid(record);
      const rkey = uri.slice(prefix.length);
      images.push({ write: { op: "create", collection: IMAGE_COLLECTION, rkey, record }, cid: copied });
      refs.push({ uri, cid: copied });
    } else refs.push({ uri, cid: found.cid });
  }
  return { ok: true, refs, images };
}
