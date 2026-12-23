// A library picture is in the public repo only while a public card there shows it (docs/domains.md, "Pictures of a moved
// card"). A save that deletes the card, or takes the picture off it, leaves the record behind; this moves it to the
// member's personal space. It goes by what the two stores hold and not by what was saved, so a try that ended half way
// is simply made again: the save records what it owes before it writes (copies.ts), and the page job carries that out.
import { imageUri, imageUris, namedImages, withImages } from "../../shared/documents/card-pictures.ts";
import type { CardRepo } from "../../shared/documents/card-repo.ts";
import { heldFor, pictureRow } from "../../shared/documents/narrowing.ts";
import { type DocumentWrite, IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { CardMoves } from "./card-visibility.ts";
import { fileOf } from "./pictures.ts";

type Card = Readonly<Record<string, unknown>>;
const cardOf = (value: unknown): Card | undefined =>
  typeof value === "object" && value !== null ? (value as Card) : undefined;

/** How long one try goes on beginning to copy pictures: the member may be waiting for the save it follows. */
const COPY_MS = 5_000;
/** @atproto/pds 0.6.0 takes 200 writes in one `applyWrites`. */
const AT_ONCE = 100;

/** The head, read before the records, so that a commit swapped on it is refused once either changed. */
async function readStore(repo: CardRepo, did: Did) {
  const head = await repo.latestCommit(did);
  if (!head.ok) return head;
  const [images, cards] = await Promise.all([
    repo.listRecords(did, IMAGE_COLLECTION),
    repo.listRecords(did, CARD_COLLECTION),
  ]);
  if (!images.ok) return images;
  if (!cards.ok) return cards;
  return { ok: true as const, head: head.cid, images: images.records, cards: cards.records };
}

/**
 * Moves each picture no public card shows out of the member's repo, its copy in the space first. False when something is
 * left for another try. Without permission for the space nothing can be kept there, so nothing is taken from the repo.
 */
export async function moveLoosePictures(
  {
    stores,
    files,
    narrowings,
  }: Pick<CardMoves, "stores" | "files"> & {
    readonly narrowings: Pick<CardMoves["narrowings"], "of">;
  },
  did: Did,
  now: () => number = () => performance.now(),
): Promise<boolean> {
  const began = now();
  const open = await readStore(stores.public, did);
  if (!open.ok) return false;
  const shown = new Set(open.cards.flatMap((card) => [...imageUris(cardOf(card.value)?.content)]));
  const found = open.images.flatMap((record) => {
    // A record that breaks the lexicon has no file that could be kept.
    const file = fileOf(record)?.file;
    const uri = imageUri(did, record.rkey);
    return file === undefined || shown.has(uri) ? [] : [{ record, file, uri }];
  });
  if (found.length === 0) return true;
  // One the member is deleting goes from both stores with its own deletion (picture-deletion.ts).
  const recorded = await narrowings.of(did);
  const loose = found.filter(({ file }) => heldFor(recorded, pictureRow(file)) === undefined);
  if (loose.length === 0) return true;
  const closed = await readStore(stores.private, did);
  if (!closed.ok) return closed.failure === "scope_missing";

  const kept = new Map(
    closed.images.flatMap((record) => {
      const file = fileOf(record)?.file;
      return file === undefined ? [] : [[file, { uri: imageUri(did, record.rkey), cid: record.cid }] as const];
    }),
  );
  const writes: DocumentWrite[] = [];
  const going: typeof loose = [];
  let left = false;
  for (const each of loose) {
    if (going.length === AT_ONCE || now() - began > COPY_MS) {
      left = true;
      break;
    }
    if (!kept.has(each.file)) {
      const bytes = await files.read("public", did, each.record.rkey, each.record.cid);
      // There is no file to keep, now or later: taking the record away would only lose what it says.
      if (bytes === null) continue;
      const sent = bytes === undefined ? undefined : await stores.private.uploadPicture(did, bytes);
      if (sent !== undefined && "failure" in sent && sent.failure === "scope_missing") return true;
      if (sent?.ok !== true) {
        // One that cannot be read now does not keep the others in the repo.
        left = true;
        continue;
      }
      const copy = { ...(each.record.value as Card), image: sent.file };
      const rkey = stores.private.allocateRkey();
      kept.set(each.file, { uri: imageUri(did, rkey), cid: await stores.private.recordCid(copy) });
      writes.push({ op: "create", collection: IMAGE_COLLECTION, rkey, record: copy });
    }
    going.push(each);
  }
  if (going.length === 0) return !left;

  // A private card can still name the public record; from here on it names the copy.
  for (const card of closed.cards) {
    const value = cardOf(card.value);
    const uses = namedImages(value?.content);
    const moved = new Map(
      going.flatMap(({ uri, record, file }) => {
        const to = kept.get(file);
        const named = uses.filter((use) => use.uri === uri);
        return to !== undefined && named.length > 0 && named.every((use) => use.cid === record.cid)
          ? [[uri, to] as const]
          : [];
      }),
    );
    if (moved.size === 0) continue;
    const content = withImages(value?.content, moved);
    writes.push({ op: "update", collection: CARD_COLLECTION, rkey: card.rkey, record: { ...value, content } });
  }
  for (let from = 0, { head } = closed; from < writes.length; from += AT_ONCE) {
    if (from > 0) {
      const next = await stores.private.latestCommit(did);
      if (!next.ok) return false;
      head = next.cid;
    }
    const written = await stores.private.applyWrites(did, writes.slice(from, from + AT_ONCE), head);
    if (!written.ok) return written.failure === "scope_missing";
  }
  const deletes = going.map(({ record }): DocumentWrite => ({
    op: "delete",
    collection: IMAGE_COLLECTION,
    rkey: record.rkey,
  }));
  return (await stores.public.applyWrites(did, deletes, open.head)).ok && !left;
}
