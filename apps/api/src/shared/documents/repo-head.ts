// The head of a member's public repo as the end of what was sent there before. Each commit names the head it was built
// on, so one that got no answer can still land, however late, while the head is the same, and never once it moved
// (com.atproto.repo.applyWrites `swapCommit`). `noted` therefore keeps the head of the last commit sent, and nothing that
// takes a card, a page or a picture away is over before `endLateWrites`.
import type { Did } from "../identity/index.ts";
import { PROFILE_COLLECTION } from "../records/profile.ts";
import type { StoreFailure } from "../store-failure.ts";
import type { ApplyRecords, CardRepo } from "./card-repo.ts";
import type { Narrowings } from "./narrowing.ts";
import { beforeCommit, isRepoBehind } from "./put-back.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "./visibility.ts";

type Moved =
  | { readonly ok: true; readonly nothing?: true }
  | { readonly ok: false; readonly reason: StoreFailure | "conflict" | "unconfirmed" };

/**
 * Commits the member's profile as it is, swapped on `head`: a write built on an earlier head is refused from then on.
 * Undefined when there is no profile either, and nothing was written. The API's repo leaves out an avatar the member
 * deleted (modules/profile/operations.ts `leavingOutGoneAvatar`).
 */
export async function commitProfileAsIs(
  repo: Pick<CardRepo, "listRecords" | "applyWrites">,
  did: Did,
  head: string,
): Promise<Awaited<ReturnType<CardRepo["applyWrites"]>> | undefined> {
  const profiles = await repo.listRecords(did, PROFILE_COLLECTION);
  if (!profiles.ok) return profiles;
  const found = profiles.records.find(({ rkey }) => rkey === MAIN_PAGE);
  if (found === undefined) return undefined;
  const record = found.value as Readonly<Record<string, unknown>>;
  return repo.applyWrites(did, [{ op: "update", collection: PROFILE_COLLECTION, rkey: MAIN_PAGE, record }], head);
}

/**
 * Moves the repo's head from `head` by committing its page as it is, or without one the member's profile. `nothing`: it
 * has neither, so the head is where it was.
 */
export async function moveHead(
  repo: Pick<CardRepo, "listRecords" | "applyWrites">,
  did: Did,
  { head, page }: { readonly head: string; readonly page: unknown },
): Promise<Moved> {
  const record = { ...(page as Readonly<Record<string, unknown>> | null), $type: PAGE_COLLECTION };
  const written =
    page === null
      ? await commitProfileAsIs(repo, did, head)
      : await repo.applyWrites(did, [{ op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record }], head);
  if (written === undefined) return { ok: true, nothing: true };
  return written.ok ? { ok: true } : { ok: false, reason: written.failure };
}

/**
 * `repo`, the public one, with the head of each commit on record before the commit is sent, and an old state of the repo
 * too (put-back.ts), which the commit would make the newest there is. Without that it is not sent.
 */
export const noted = (repo: CardRepo, narrowings: Narrowings): CardRepo => ({
  ...repo,
  async applyWrites(did, writes, swap) {
    let kept: (saved: ApplyRecords) => Promise<void>;
    try {
      const looked = await beforeCommit({ repo, narrowings }, did, writes);
      if (looked === undefined) return { ok: false, failure: "pds_unreachable" };
      kept = looked;
      await narrowings.sending(did, swap);
    } catch {
      return { ok: false, failure: "pds_unreachable" };
    }
    const saved = await repo.applyWrites(did, writes, swap);
    if (saved.ok) await kept(saved.records);
    return saved;
  },
});

/**
 * Makes sure that no commit sent to the repo before now can still land: when the last one was built on the head the repo
 * still has, the head is moved. Not `ok` when that cannot be done, and then nothing may be called over. Caller holds the
 * page's lease, so nobody sends one meanwhile. The head of a repo that is behind what is known here is not moved, as that
 * would only make an old state the newest one. `page_gone`: it has no page and no profile to move it with, and neither is
 * made for it: the member does by choosing who sees their page. `unconfirmed`: moving it got no answer that says what became of it.
 */
export async function endLateWrites(
  repo: CardRepo,
  narrowings: Pick<Narrowings, "sentOn" | "known">,
  did: Did,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly reason: StoreFailure | "unconfirmed" | "page_gone" }
> {
  const sent = await narrowings.sentOn(did);
  if (sent === undefined) return { ok: true };
  const head = await repo.latestCommit(did);
  if (!head.ok) return { ok: false, reason: head.failure };
  if (head.cid !== sent) return { ok: true };
  if (await isRepoBehind(narrowings, did, head.rev)) return { ok: false, reason: "pds_unreachable" };
  const page = await repo.loadPage(did);
  if (!page.ok) return { ok: false, reason: page.failure };
  const moved = await moveHead(repo, did, { head: head.cid, page: page.value });
  // Refused because the head has moved, be it by the late commit itself: what is read from here on includes it.
  if (moved.ok) return moved.nothing === true ? { ok: false, reason: "page_gone" } : { ok: true };
  return moved.reason === "conflict" ? { ok: true } : { ok: false, reason: moved.reason };
}
