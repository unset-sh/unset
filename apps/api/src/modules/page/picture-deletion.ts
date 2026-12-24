// Deleting a picture from the library, held as a card's deletion is (narrowing.ts, docs/decisions/0023): recorded
// before the member's PDS is asked, so nobody else is shown the picture from then on, then tried until it is done. The
// page job tries again where that can help; after a refusal the member deletes it again or shows it again.
import type { Did } from "../../shared/identity/index.ts";
import {
  holds,
  type Narrowing,
  type Narrowings,
  pictureFile,
  pictureKeys,
  pictureRow,
  withPictureKeys,
} from "../../shared/documents/narrowing.ts";
import { mayPass } from "../../shared/documents/own-documents.ts";
import { endLateWrites } from "../../shared/documents/repo-head.ts";
import { deletePicture, type PictureGone, pictureGone, type Stores } from "./pictures.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";

/** Why a deletion is not done: the PDS or the page's lock, the sign-in, or a card whose text cannot be changed here. */
export type PictureHeld = "pds_unreachable" | "session_ended" | "scope_missing" | "failed" | "card_kept" | "page_gone";

export type PictureDeletion = {
  readonly stores: Stores;
  readonly narrowings: Narrowings;
  /** Takes the audiences' copies of the cards away; false when that failed. */
  readonly withdraw: (did: Did) => Promise<boolean>;
  /** Gives the member their generated avatar back when `file` is the avatar they chose (`dropped`). */
  readonly dropAvatar: (did: Did, file: string) => Promise<{ readonly ok: true; readonly dropped: boolean } | Refused>;
};
type WriteFailure = StoreFailure | "conflict";
type Refused = { readonly ok: false; readonly reason: WriteFailure };

/**
 * Records the deletion of `file`. `keys`: the library records that hold it, as the member's page listed them, since the
 * PDS that knows them may be away. Naming another picture's record only hides that one, on the member's own page.
 */
export async function holdPicture(
  narrowings: Narrowings,
  did: Did,
  file: string,
  keys: readonly string[],
): Promise<{ readonly row: Narrowing; readonly before: Narrowing | undefined }> {
  const before = (await narrowings.of(did)).find((each) => each.card === pictureRow(file));
  const row = await narrowings.begin(did, {
    card: pictureRow(file),
    level: "only-me",
    ownLevel: null,
    withPage: false,
    sourceCid: withPictureKeys(pictureKeys(before), new Map(keys.map((key) => [key, []]))),
    deletes: true,
  });
  return { row, before };
}

/**
 * One try at the deletion on record as `row`. `none`: neither store has the picture. `again`: the page job tries it
 * once more. Where that cannot help the row says that the member is asked.
 */
export async function tryPicture(
  { stores, narrowings, withdraw, dropAvatar }: PictureDeletion,
  did: Did,
  row: Narrowing,
  by: "member" | "job",
): Promise<"done" | "none" | { readonly again: boolean; readonly reason: PictureHeld }> {
  const file = pictureFile(row) ?? "";
  let last: Narrowing | null = row;
  const finished = async ({ rev, others }: PictureGone): Promise<void> => {
    if (last === null) return;
    const keys = [...pictureKeys(last)].map(
      ([key, end]) => [key, end.rev === undefined ? { ...end, rev, now: others.get(key) } : end] as const,
    );
    await narrowings.update(did, last, { state: "finished", sourceCid: withPictureKeys(new Map(keys)) });
  };
  const left = async (failure: WriteFailure | "unconfirmed" | "card_kept" | "page_gone") => {
    // Whatever the page is by now, the picture still goes: a change meanwhile is only a reason to try again.
    const again = failure === "conflict" || failure === "page_gone" || mayPass(failure);
    if (!again && last !== null) await narrowings.update(did, last, { state: "conflict" });
    const reason = failure === "conflict" || failure === "unconfirmed" ? "pds_unreachable" : failure;
    return { again, reason };
  };
  if (!(await withdraw(did))) return left("pds_unreachable");
  // A card on its way to everyone would bring its pictures along, under keys nobody can tell yet.
  const ended = await endLateWrites(stores.public, narrowings, did);
  // As for the deletion below, the job does not repeat for ever what gets no clear answer.
  if (!ended.ok) return left(ended.reason === "unconfirmed" && by === "job" ? "failed" : ended.reason);
  const avatar = await dropAvatar(did, file);
  if (!avatar.ok) return left(avatar.reason);
  const deleted = await deletePicture(stores, did, file, async (keys) => {
    last = await narrowings.update(did, row, { sourceCid: withPictureKeys(pictureKeys(row), keys) });
    return last !== null;
  });
  if (deleted.ok) {
    await finished(deleted.gone);
    return "done";
  }
  if (!("code" in deleted)) return left(deleted.failure);
  if (deleted.code === "not_found") {
    await finished(deleted.gone);
    return "none";
  }
  if (deleted.code !== "unconfirmed" || by === "member") return left(deleted.code);
  // The job's own try got no answer: what the stores hold now decides, so it is not repeated for ever.
  const now = await pictureGone(stores, did, file);
  if (!now.ok) return left(now.failure);
  if (now.gone === undefined) return left("failed");
  await finished(now.gone);
  return "done";
}

/** Lets everyone see the picture again, as the member asked; false when no deletion of it is waiting. */
export async function keepPicture(narrowings: Narrowings, did: Did, file: string): Promise<boolean> {
  const row = (await narrowings.of(did)).find((each) => each.card === pictureRow(file));
  if (row === undefined || !holds(row)) return false;
  await narrowings.clear(did, row);
  return true;
}
