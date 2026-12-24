// A member's public repo that is behind what is known of it here: their PDS was put back to an earlier state, or is only
// slow. Either can bring back what was closed or deleted. Whether a version is the page or a card as it is now is told by
// `isCurrent` (narrowing.ts) alone. This says it for the repo as it stands now, for the page job (`lookAtRepo`) and
// before each commit (`beforeCommit`), which would make an old state the newest there is. A repo seen behind is marked
// (BEHIND) before anything is sent to it. A version that may be from before stays as closed as it was, and once the index
// shows that it is back for good its member is asked: the change is then in `conflict`, `putBack`.
import type { Did } from "../identity/index.ts";
import type { ApplyRecords, CardRepo } from "./card-repo.ts";
import {
  BEHIND,
  holds,
  type Indexed,
  isCurrent,
  type Narrowing,
  type Narrowings,
  pageLimit,
  type PublicKnown,
  stricter,
  WHOLE_PAGE,
} from "./narrowing.ts";
import type { DocumentWrite } from "./page-commit.ts";
import { CARD_COLLECTION } from "./public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION, readVisibility } from "./visibility.ts";

type Look<R> = { readonly repo: R; readonly narrowings: Narrowings };
type Seen = { readonly known: PublicKnown; readonly changes: readonly Narrowing[]; readonly head: string | undefined };

/**
 * `current`: `page` is the page as it is now, or its member was asked. `older`: the repo is behind, so it can take away
 * and never opens. `unproven`: the page is open to more people than it was closed to, and nobody can say yet who opened it.
 */
export type Looked = { readonly page: unknown; readonly state: "current" | "older" | "unproven" };

const markOf = (changes: readonly Narrowing[]) => changes.find((each) => each.card === BEHIND);
const isBehind = ({ known: { newest }, head }: Seen): boolean =>
  newest !== null && (head === undefined || head < newest);

/** Whether a repo at revision `head` is behind what is known of it here. */
export const isRepoBehind = async (
  narrowings: Pick<Narrowings, "known">,
  did: Did,
  head: string | undefined,
): Promise<boolean> => isBehind({ known: await narrowings.known(did), changes: [], head });

/** Marks the repo as behind the latest revision known, with the level its page was at then. */
async function mark(narrowings: Narrowings, did: Did, { known, changes }: Seen): Promise<readonly Narrowing[]> {
  const before = markOf(changes);
  if (known.newest === null || before?.rev === known.newest) return changes;
  const page = known.indexed.get(WHOLE_PAGE);
  // The page the index has may be the old one already, from an earlier time the repo was behind.
  const told =
    before === undefined || (page !== undefined && isCurrent(changes, WHOLE_PAGE, { ...page, indexed: page }));
  await narrowings.behind(did, { rev: known.newest, level: told ? (known.level ?? "public") : before.level });
  return narrowings.of(did);
}

/** The index's row for `cid`, when that is the version it has. */
const indexedAs = (
  { known }: Pick<Seen, "known">,
  card: string,
  cid: string | null | undefined,
): Indexed | undefined => {
  const indexed = known.indexed.get(card);
  return cid != null && indexed?.cid === cid ? indexed : undefined;
};

const isCardCurrent = (seen: Seen, card: string, cid: string | null): boolean =>
  isCurrent(seen.changes, card, { cid, indexed: indexedAs(seen, card, cid), head: seen.head }, seen.known.newest);

/** Whether `page` lets in more people than it was closed to, with nothing that says the member opened it. */
function opensUnproven(seen: Seen, page: { readonly value: unknown; readonly cid?: string | null }): boolean {
  const limit = pageLimit(seen.changes);
  const stored = readVisibility(page.value);
  if (limit === undefined || stricter(stored, limit) === stored) return false;
  return !isCardCurrent(seen, WHOLE_PAGE, page.cid ?? null);
}

/** Holds `card` as it was closed, until its member says who sees the version that is back. */
async function ask(
  { narrowings }: Pick<Look<unknown>, "narrowings">,
  did: Did,
  seen: Seen,
  card: string,
  cid: string | null,
) {
  const level = card === WHOLE_PAGE ? (pageLimit(seen.changes) ?? "only-me") : "only-me";
  const row =
    seen.changes.find((each) => each.card === card) ??
    (await narrowings.begin(did, { card, level, ownLevel: null, withPage: false, sourceCid: cid }));
  const putBack = cid === null ? undefined : true;
  await narrowings.update(did, row, {
    state: "conflict",
    sourceCid: cid,
    deletes: undefined,
    unsent: undefined,
    putBack,
  });
}

/**
 * Looks at the repo as it is now: marks it when it is behind, asks about what is back, and ends the mark once nothing in
 * it is in doubt. Undefined when the page cannot be read. Caller holds the page's lease.
 */
export async function lookAtRepo(
  { repo, narrowings }: Look<Pick<CardRepo, "latestCommit" | "loadPage" | "loadCard" | "listRecords">>,
  did: Did,
): Promise<Looked | undefined> {
  // Known before the PDS is asked, and its revision before the page: the page is then no older than it.
  const known = await narrowings.known(did);
  const changes = await narrowings.of(did);
  const commit = known.newest === null ? undefined : await repo.latestCommit(did);
  let seen: Seen = { known, changes, head: commit?.ok === true ? commit.rev : undefined };
  const page = await repo.loadPage(did);
  if (!page.ok) return undefined;
  if (isBehind(seen)) {
    if (seen.head !== undefined) await mark(narrowings, did, seen);
    return { page: page.value, state: "older" };
  }
  // It is at that very revision, so it was only slow.
  if (seen.head !== undefined && markOf(changes)?.rev === seen.head) {
    await narrowings.behind(did, null);
    seen = { ...seen, changes: changes.filter((each) => each.card !== BEHIND) };
  }
  const cid = page.cid ?? null;
  const row = changes.find((each) => each.card === WHOLE_PAGE);
  let state: Looked["state"] = "current";
  if (row === undefined || !holds(row)) {
    if (opensUnproven(seen, page)) {
      // A page that is gone reads as public, and nobody can say whether its member meant that.
      if (cid === null || indexedAs(seen, WHOLE_PAGE, cid) !== undefined)
        await ask({ narrowings }, did, seen, WHOLE_PAGE, cid);
      else state = "unproven";
    } else if (row !== undefined && cid !== null && row.level !== readVisibility(page.value))
      await narrowings.update(did, row, {
        level: readVisibility(page.value),
        rev: seen.head ?? null,
        // What proved it is no later than that revision.
        sourceCid: cid,
      });
  }
  await lookAtCards({ repo, narrowings }, did, seen, state !== "unproven");
  return { page: page.value, state };
}

/** Asks about each card that is back. With a mark, every card is looked at, and none left in doubt ends it. */
async function lookAtCards(
  { repo, narrowings }: Look<Pick<CardRepo, "loadCard" | "listRecords">>,
  did: Did,
  seen: Seen,
  pageTold: boolean,
): Promise<void> {
  for (const { card, state } of seen.changes) {
    const indexed = card === WHOLE_PAGE || state !== "finished" ? undefined : seen.known.indexed.get(card);
    if (indexed === undefined || isCardCurrent(seen, card, indexed.cid)) continue;
    const there = await repo.loadCard(did, card);
    if (there.ok && there.cid === indexed.cid) await ask({ narrowings }, did, seen, card, there.cid);
  }
  const behind = markOf(seen.changes);
  if (behind === undefined) return;
  const listed = await repo.listRecords(did, CARD_COLLECTION);
  if (!listed.ok) return;
  let doubts = pageTold ? 0 : 1;
  for (const { rkey, cid } of listed.records) {
    if (seen.changes.some((each) => each.card === rkey) || isCardCurrent(seen, rkey, cid)) continue;
    if (indexedAs(seen, rkey, cid) === undefined) doubts += 1;
    else await ask({ narrowings }, did, seen, rkey, cid);
  }
  if (doubts === 0) await narrowings.behind(did, null);
}

/** The same before a write to the repo that is neither the page nor a card, as the profile's; false when it may not go. */
export const mayCommit = (look: Parameters<typeof beforeCommit>[0], did: Did): Promise<boolean> =>
  // Told as a server that did not answer.
  // ast-grep-ignore: no-silent-catch
  beforeCommit(look, did, []).then(
    (looked) => looked !== undefined,
    () => false,
  );

/**
 * What a commit of `writes` would hide is put on record before it is sent: an old state of the repo, and an old version of
 * the page or a card it writes over. The answer, called with what was saved, records the new versions of cards the member
 * has open. Undefined when the repo's state cannot be told: then nothing may be sent. Caller holds the page's lease.
 */
export async function beforeCommit(
  { repo, narrowings }: Look<Pick<CardRepo, "latestCommit" | "loadPage" | "loadCard">>,
  did: Did,
  writes: readonly DocumentWrite[],
): Promise<((saved: ApplyRecords) => Promise<void>) | undefined> {
  const known = await narrowings.known(did);
  const commit = await repo.latestCommit(did);
  if (!commit.ok) return undefined;
  let seen: Seen = { known, changes: await narrowings.of(did), head: commit.rev };
  if (isBehind(seen)) {
    if (seen.head === undefined) return undefined;
    seen = { ...seen, changes: await mark(narrowings, did, seen) };
  }
  const behind = markOf(seen.changes);
  const written = writes.filter((write) => write.op !== "delete");
  const opened = new Map<number, Narrowing | undefined>();
  for (const [at, { op, collection, rkey }] of written.entries()) {
    const card = collection === CARD_COLLECTION ? rkey : WHOLE_PAGE;
    if (card === WHOLE_PAGE && (collection !== PAGE_COLLECTION || rkey !== MAIN_PAGE)) continue;
    const row = seen.changes.find((each) => each.card === card);
    if (row === undefined ? behind === undefined : holds(row)) continue;
    if (card === WHOLE_PAGE) {
      const page = await repo.loadPage(did);
      if (!page.ok) return undefined;
      if (opensUnproven(seen, page)) await ask({ narrowings }, did, seen, card, page.cid ?? null);
      continue;
    }
    if (op === "update") {
      const there = await repo.loadCard(did, card);
      if (!there.ok) return undefined;
      if (!isCardCurrent(seen, card, there.cid)) {
        await ask({ narrowings }, did, seen, card, there.cid);
        continue;
      }
    }
    opened.set(at, row);
  }
  return async (saved) => {
    for (const [at, row] of opened) {
      const cid = saved[at]?.cid;
      const write = written[at];
      if (cid === undefined || write === undefined) continue;
      const level = "public" as const;
      const held =
        row ??
        (await narrowings.begin(did, { card: write.rkey, level, ownLevel: null, withPage: false, sourceCid: cid }));
      await narrowings.update(did, held, {
        state: "finished",
        sourceCid: cid,
        rev: behind?.rev ?? null,
        deletes: undefined,
        unsent: undefined,
      });
    }
  };
}
