// The page job's try at one member's page, also run at sign-in: finishes the changes to fewer people a request left part
// way and the deletions of cards and pictures (narrowing.ts), brings the authorizer and each card's place in line with
// the page, publishes to the audiences what a save still owes them, then ends each change whose writes have all landed.
// Everything it does may be repeated. It opens a card to more people only when the member opened its page and nothing but
// the page kept the card in (card-visibility.ts `rehomeCards`). While the member's account is inactive nothing is opened or
// published: that waits for their return (libs/postgres/account-checks.ts), and what takes away goes on.
import type { Did } from "../../shared/identity/index.ts";
import {
  type CardMoves,
  finishDelete,
  followsPage,
  landed,
  rehomeCards,
  setCardVisibility,
} from "./card-visibility.ts";
import { heldFor, LATE_COPIES, type Narrowing, pictureFile, WHOLE_PAGE } from "../../shared/documents/narrowing.ts";
import { endLateWrites } from "../../shared/documents/repo-head.ts";
import { type PictureDeletion, tryPicture } from "./picture-deletion.ts";
import type { PageReconciled } from "../profile/contracts.ts";
import { narrows, type Visibility } from "../../shared/documents/visibility.ts";

/** The page's own level, kept in line with the authorizer (modules/profile/operations.ts `createProfileVisibility`). */
type PageLevel = {
  /** `stored`: the level the page's record says; null without a page. */
  get(did: Did): Promise<{ readonly ok: true; readonly stored: Visibility | null } | { readonly ok: false }>;
  /** Finishes `held`, a change to the whole page, or leaves it to the member without one; false when it could not. */
  resume(did: Did, held: Narrowing): Promise<boolean>;
  /** Holds the recorded level to the page, and says what came of it. */
  reconcile(did: Did): Promise<PageReconciled>;
};

export type PageFinish = {
  readonly moves: CardMoves;
  readonly pages: PageLevel;
  /** Brings the audiences' spaces in line with the member's private page; false when some are not. */
  readonly publish: (did: Did) => Promise<boolean>;
  /** Whether an earlier save or try still owes the audiences that, or a picture is to leave the repo (copies.ts). */
  readonly owed: (did: Did) => Promise<boolean>;
  /** Whether the member's account is active, asked right before anything is opened or published. */
  readonly active: (did: Did) => Promise<boolean>;
  readonly dropAvatar: PictureDeletion["dropAvatar"];
};

/**
 * What a pass leaves for another try. `cards`: the page was read and its level recorded, and a card, a copy or a change
 * is still to be finished, or its PDS had it in an older state than one known here. `pictures`: only pictures no public card shows are, which could not leave the public repo.
 * `unread`: the page could not be read, or its level not recorded. `waits`: the rest needs the member's account to be
 * active again.
 */
export type PageFinished = "done" | "cards" | "pictures" | "unread" | "waits";

/** Caller holds the page's lock. */
export async function finishPage(
  { moves, pages, publish, owed, active, dropAvatar }: PageFinish,
  did: Did,
): Promise<PageFinished> {
  const { narrowings } = moves;
  const waiting = (await narrowings.of(did)).filter((each) => each.state === "moving");
  const late = heldFor(waiting, LATE_COPIES);
  const moving = waiting.filter((each) => each !== late);
  if (moving.length > 0 && !(await moves.withdraw(did)))
    return (await pages.reconcile(did)) === "unread" ? "unread" : "cards";
  const whole = heldFor(moving, WHOLE_PAGE);
  const closed = whole !== undefined && (await pages.resume(did, whole));
  // A change that cannot be written still has its level recorded, held to it, from a page anyone can read.
  const reconciled = closed ? "now" : await pages.reconcile(did);
  // The page is as it is now all the same; what could not be looked at is for the next try.
  const level = reconciled === "partly" ? "now" : reconciled;
  // Only the page as it is now lets more people in: an older state may be from before the member closed it, or a card.
  const mayOpen = async () => level === "now" && (await active(did));
  const withdrawn: CardMoves = { ...moves, withdraw: () => Promise.resolve(true) };
  let left = whole === undefined || closed ? 0 : 1;
  const done: Narrowing[] = [];
  // Before a card is moved, which would copy a picture that is to go.
  const pictures = moving.filter((each) => pictureFile(each) !== undefined);
  for (const picture of pictures) {
    const tried = await tryPicture({ ...withdrawn, dropAvatar }, did, picture, "job");
    if (typeof tried === "object" && tried.again) left += 1;
  }
  const cards = moving.filter((each) => each.card !== WHOLE_PAGE && !pictures.includes(each));
  // Asked again right before a card is public: copying its pictures can take long.
  const opening: CardMoves = { ...withdrawn, mayOpen };
  const tried = new Set<string>();
  for (const card of cards) {
    // `rehomeCards` closes it when its page is for fewer people, and opens nothing.
    if (card.deletes !== true && followsPage(card) && !(await mayOpen())) continue;
    tried.add(card.card);
    if (card.deletes === true) {
      if (!(await finishDelete(withdrawn, did, card))) left += 1;
      continue;
    }
    const result = await setCardVisibility(opening, did, card.card, null, card.ownLevel, "retry");
    if (result.ok) done.push(result.narrowing ?? card);
    // The member deleted it meanwhile.
    else if (result.reason === "not_found") done.push(card);
    else if (result.reason !== "two_versions" && result.reason !== "page_invalid") left += 1;
  }
  const { unmoved, moved, waiting: unopened } = await rehomeCards(withdrawn, did, tried, mayOpen);
  const owes = late !== undefined || moving.length + moved.length > 0 || (await owed(did));
  // The changes stay recorded until the page is read as it is now, and the audiences have it so.
  if (level === "unread") return "unread";
  if (level !== "now") return level === "kept" || owes || left + unmoved + unopened > 0 ? "cards" : "done";
  if (owes && !(await active(did))) return left + unmoved > 0 ? "cards" : "waits";
  if (owes && !(await publish(did))) return "cards";
  if (late !== undefined) await narrowings.clear(did, late);
  await landed(narrowings, did, [
    ...done,
    ...moved,
    ...(whole !== undefined && closed && unmoved === 0 ? [whole] : []),
  ]);
  const settled = await settle({ moves, pages }, did);
  if (left + unmoved > 0 || !settled || reconciled === "partly") return "cards";
  // Asked after the publication: what it could not take out of the repo is still on record.
  if (owes && (await owed(did))) return "pictures";
  return unopened > 0 ? "waits" : "done";
}

/**
 * What can be done for the page of a member who is signed in nowhere, which is to record the level its public record
 * says. `waits`: something only their grant can finish is still owed, and their next sign-in finishes it. A card out of
 * place is not looked for: no reader is given one the page closes, and the sign-in moves it. Caller holds the page's lock.
 */
export async function confirmPage(
  { moves, pages, owed }: Pick<PageFinish, "moves" | "pages" | "owed">,
  did: Did,
): Promise<"done" | "cards" | "waits" | "unread"> {
  const level = await pages.reconcile(did);
  if (level === "unread") return "unread";
  if (level === "kept" || level === "partly") return "cards";
  const open = (await moves.narrowings.of(did)).some(({ state }) => state === "moving" || state === "settling");
  return open || (await owed(did)) ? "waits" : "done";
}

/**
 * Ends each change whose writes have landed, once the public repo is seen without it. What the index has from before the
 * revision read here stays hidden from then on, whatever version it is; a later one is new. A card or page that is
 * public again by now is the member's to answer. Gone is only what the repo says it does not have, asked for by its own
 * key; what cannot be told yet waits for its next turn. Nothing ends while an earlier commit to the repo may still land
 * (repo-head.ts), which is ended here also when no change waits. False when that could not be done, or something could
 * not be looked at: its row stays, and the database wakes the job for it.
 */
async function settle({ moves, pages }: Pick<PageFinish, "moves" | "pages">, did: Did): Promise<boolean> {
  const { narrowings, stores } = moves;
  if (!(await endLateWrites(stores.public, narrowings, did)).ok) return false;
  const waiting = (await narrowings.of(did)).filter((each) => each.state === "settling");
  if (waiting.length === 0) return true;
  // Before the records: one written after it is then either seen here or later than it.
  const head = await stores.public.latestCommit(did);
  if (!head.ok || head.rev === undefined) return false;
  let all = true;
  for (const each of waiting) {
    const whole = each.card === WHOLE_PAGE;
    let again: boolean;
    if (whole) {
      const page = await pages.get(did);
      if (!page.ok) {
        all = false;
        continue;
      }
      again = page.stored !== null && narrows(page.stored, each.level);
    } else {
      const card = await stores.public.loadCard(did, each.card);
      if (!card.ok && card.failure !== "not_found") {
        all = false;
        continue;
      }
      again = card.ok;
    }
    // Deleted, and there again since: what is asked of the member is who sees it.
    if (again) await narrowings.update(did, each, { state: "conflict", deletes: undefined });
    // Kept for a card that was never public too: a reader already on its way tells from the row that it changed.
    else {
      // The index can have it from a later revision than a repo that was put back is at: that one stays hidden too.
      const rev = each.known !== undefined && each.known > head.rev ? each.known : head.rev;
      await narrowings.update(did, each, { state: "finished", rev, sourceCid: null });
    }
  }
  return all;
}
