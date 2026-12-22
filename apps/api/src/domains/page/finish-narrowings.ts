// The graph worker's pass over one member's page, also run at sign-in: finishes the changes to fewer people a request
// left part way (narrowing.ts), brings the authorizer and each card's place in line with the page, then ends
// each change whose writes have all landed. Everything it does may be repeated, and none of it opens anything.
import type { Did } from "../identity/index.ts";
import type { ProfileVisibilityOperations } from "../profile/operations.ts";
import { type CardMoves, landed, rehomeCards, setCardVisibility } from "./card-visibility.ts";
import { heldFor, type Narrowing, WHOLE_PAGE } from "./narrowing.ts";
import { narrows } from "./visibility.ts";

export type PageFinish = {
  readonly moves: CardMoves;
  readonly pages: Pick<ProfileVisibilityOperations, "get" | "resume" | "sync">;
  /** Brings the audiences' spaces in line with the member's private page; false when some are not. */
  readonly publish: (did: Did) => Promise<boolean>;
};

/** Caller holds the page's lock. False when something is left that another try may finish. */
export async function finishPage({ moves, pages, publish }: PageFinish, did: Did): Promise<boolean> {
  const { narrowings } = moves;
  const moving = (await narrowings.of(did)).filter((each) => each.state === "moving");
  if (moving.length > 0 && !(await moves.withdraw(did))) return false;
  const withdrawn: CardMoves = { ...moves, withdraw: () => Promise.resolve(true) };

  const whole = heldFor(moving, WHOLE_PAGE);
  const level = whole === undefined ? await pages.sync(did) : await pages.resume(did, whole);
  let left = level ? 0 : 1;
  const done: Narrowing[] = [];
  const cards = moving.filter((each) => each.card !== WHOLE_PAGE);
  for (const card of cards) {
    const result = await setCardVisibility(withdrawn, did, card.card, null, card.ownLevel, "retry");
    if (result.ok) done.push(result.narrowing ?? card);
    // The member deleted it meanwhile.
    else if (result.reason === "not_found") done.push(card);
    else if (result.reason !== "two_versions" && result.reason !== "page_invalid") left += 1;
  }
  const { unmoved, moved } = await rehomeCards(withdrawn, did, new Set(cards.map((each) => each.card)));
  if (moving.length + moved.length > 0 && !(await publish(did))) return false;
  await landed(narrowings, did, [...done, ...moved, ...(whole !== undefined && level && unmoved === 0 ? [whole] : [])]);
  await settle({ moves, pages }, did);
  return left + unmoved === 0;
}

/**
 * Ends each change whose writes have landed, once the public repo is seen without it. What the index has from before the
 * revision read here stays hidden from then on, whatever version it is; a later one is new. A card or page that is
 * public again by now is the member's to answer. Gone is only what the repo says it does not have, asked for by its own
 * key; what cannot be told yet waits for its next turn.
 */
async function settle({ moves, pages }: Omit<PageFinish, "publish">, did: Did): Promise<void> {
  const { narrowings, stores } = moves;
  const waiting = (await narrowings.of(did)).filter((each) => each.state === "settling");
  if (waiting.length === 0) return;
  // Before the records: one written after it is then either seen here or later than it.
  const head = await stores.public.latestCommit(did);
  if (!head.ok || head.rev === undefined) return;
  for (const each of waiting) {
    const whole = each.card === WHOLE_PAGE;
    let again: boolean;
    if (whole) {
      const page = await pages.get(did);
      if (!page.ok) continue;
      again = narrows(page.stored, each.level);
    } else {
      const card = await stores.public.loadCard(did, each.card);
      if (!card.ok && card.failure !== "not_found") continue;
      again = card.ok;
    }
    if (again) await narrowings.update(did, each, { state: "conflict" });
    // A card that was never public has no old version to hide.
    else if (!whole && each.sourceCid === null && each.rev === null) await narrowings.clear(did, each);
    else await narrowings.update(did, each, { state: "finished", rev: head.rev, sourceCid: null });
  }
}
