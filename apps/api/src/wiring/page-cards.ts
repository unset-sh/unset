// A page's level and the cards it places: each card store is guarded by the page's lease, and moving cards reads their
// pictures through the upload's check, so a picture Ozone refused stays where it is. The API's requests and its page job
// (page-job.ts) move cards with these same pieces.
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { allowsFence, PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import { type PublicRepos, readWithoutGrant } from "../libs/atproto/pds/page-store.ts";
import { PROFILE } from "../libs/atproto/pds/profile-record.ts";
import { createRecordStore } from "../libs/atproto/pds/record-store.ts";
import { createSpaceCardRepo, type SpaceType } from "../libs/atproto/pds/space-repo.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createInactiveAccounts } from "../libs/postgres/inactive-accounts.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { createPageNarrowings, recordLevel } from "../libs/postgres/page-narrowings.ts";
import { createPageUnpublished } from "../libs/postgres/page-unpublished.ts";
import { createPageTurns } from "../libs/postgres/page-turns.ts";
import type { LeaseTimes } from "../libs/postgres/work-lease.ts";
import type { AuthzFacts } from "../shared/authz/index.ts";
import type { Did } from "../shared/identity/index.ts";
import { type CardMoves, pictureFiles } from "../modules/page/card-visibility.ts";
import { confirmPage, finishPage, type PageFinished } from "../modules/page/finish-narrowings.ts";
import { MAIN_PAGE } from "../shared/documents/visibility.ts";
import { PROFILE_COLLECTION } from "../shared/records/profile.ts";
import { AUDIENCE_SPACES } from "../shared/records/audience.ts";
import { createLevelTurns, type LevelTimes } from "../modules/page/level-turns.ts";
import { publishPage, withdrawAudience } from "../modules/page/audience-copies.ts";
import { recordedCopies } from "../modules/page/copies.ts";
import { loosePictures, moveLoosePictures } from "../modules/page/loose-pictures.ts";
import { createProfileVisibility, type ProfileStore } from "../modules/profile/operations.ts";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { holds, isAvatarGone } from "../shared/documents/narrowing.ts";
import { mayCommit } from "../shared/documents/put-back.ts";
import { commitProfileAsIs, noted } from "../shared/documents/repo-head.ts";
import type { PictureDeletion } from "../modules/page/picture-deletion.ts";
import { dropAvatarIn, leavingOutGoneAvatar, withoutGoneAvatar } from "../modules/profile/operations.ts";
import type { Images } from "./images.ts";
import type { Stores } from "./stores.ts";

type LevelFacts = Pick<AuthzFacts, "readingNow" | "recordProfileVisibility" | "narrowProfileVisibility">;

/**
 * `facts` as a page change may use them: a page is read as of now, and its level recorded, only while its lease is held.
 * Whoever has the lease next may be narrowing the page, and a level read after theirs would win over it.
 */
export const leasedFacts = <F extends LevelFacts>(
  lease: Pick<ReturnType<typeof createPageLease>, "only">,
  facts: F,
): F => ({
  ...facts,
  readingNow: lease.only(() => facts.readingNow()),
  recordProfileVisibility: lease.only((...level: Parameters<AuthzFacts["recordProfileVisibility"]>) =>
    facts.recordProfileVisibility(...level),
  ),
  narrowProfileVisibility: lease.only((...level: Parameters<AuthzFacts["narrowProfileVisibility"]>) =>
    facts.narrowProfileVisibility(...level),
  ),
});

/**
 * A change to a whole page moves its cards between the member's places, in calls to a PDS that may be slow. What is left
 * after this is the page job's, whose own try is as long (page-job.ts).
 */
const SAVE_MS = 5 * 60_000;

/** One writer at a time for a member's page, in every process (libs/postgres/page-turns.ts). */
export function wirePageLease(
  {
    sessionStore,
    memberServerLockPool: pageLockPool,
    ...stores
  }: Pick<Stores, "log" | "pool" | "lockPool" | "memberServerLockPool"> & {
    readonly sessionStore: Pick<Stores["sessionStore"], "get">;
  },
  times: LeaseTimes = { totalMs: SAVE_MS },
) {
  const { hold, taken, within } = createPageTurns(
    {
      ...stores,
      pageLockPool,
      fenced: async (did) => {
        const scope = (await sessionStore.get(did))?.tokenSet.scope;
        return scope === undefined || allowsFence(scope, did);
      },
    },
    times,
  );
  return { ...createPageLease(hold), taken, written: within };
}

export function wirePageCards(
  deps: PageCardDeps,
  { libraryImages, privateImages }: Pick<Images, "libraryImages" | "privateImages">,
) {
  const { log, pool, pdsCall: unleased, facts, publicRepos, publicProfiles } = deps;
  const { taken, written, run, ...pageLease } = wirePageLease(deps, deps.leaseTimes);
  // The guard stops a store before it starts; this, each request that writes, after what the store reads first.
  const pdsCall = underLease(unleased, pageLease);
  const guardedSpace = (type: SpaceType) => pageLease.guard(createSpaceCardRepo(pdsCall, type, pageLease.spaces));
  const files = pictureFiles({ public: libraryImages.readStored, private: privateImages.read });
  const recorded = createPageNarrowings(pool);
  const levels = createLevelTurns({
    lease: { run },
    narrowings: recorded,
    // One with the look at the turn: a process that slept past its lease changes nothing that whoever had the turn since
    // has read or written.
    write: (change) => written((tx) => change(createPageNarrowings(tx))),
    record: (...asked) => recordLevel(pool, ...asked),
    taken,
    shownLevel: publicProfiles === undefined ? undefined : (did, card) => publicProfiles.shownLevel(did, card),
    times: deps.levelTimes,
  });
  const narrowings: typeof recorded = {
    ...recorded,
    ...levels.narrowings,
    begin: pageLease.only(levels.narrowings.begin),
  };
  const privateCards = guardedSpace(PRIVATE_SPACE);
  /** The turns whose last batch to the private page has landed: no batch from before it can any more. */
  const settledTurns = new WeakSet<object>();
  const publicRepo = noted(pageLease.guard(createCardRepo(pdsCall)), narrowings);
  const pageCards = {
    public: leavingOutGoneAvatar(publicRepo, (...asked) => avatarGone(...asked)),
    private: {
      ...privateCards,
      applyWrites: async (...batch: Parameters<typeof privateCards.applyWrites>) => {
        const turn = pageLease.spaces();
        if (turn !== undefined) settledTurns.delete(turn);
        const saved = await privateCards.applyWrites(...batch);
        if (turn !== undefined && saved.ok) settledTurns.add(turn);
        return saved;
      },
    },
  };
  const profiles: ProfileStore = createRecordStore(pdsCall, PROFILE);
  /** Asked before a write to the public repo that `pageCards` does not make: an old state of it is on record first. */
  const mayWriteOther = (did: Did) => mayCommit({ repo: pageCards.public, narrowings }, did);
  const dropAvatar: PictureDeletion["dropAvatar"] = async (did, file) =>
    pageLease.held() && (await mayWriteOther(did))
      ? dropAvatarIn(profiles)(did, file)
      : { ok: false, reason: "pds_unreachable" };
  const index = createAppviewIndex(pool);
  /** Whether avatar `file`, in version `cid` of the profile on the member's PDS, is a picture they deleted. */
  const avatarGone = async (did: Did, file: string, cid: string | null): Promise<"yes" | "no" | "untold"> => {
    const over = (await narrowings.of(did)).filter((each) => !holds(each));
    if (!isAvatarGone(over, file, null)) return "no";
    // Also of a member who moved: what the index says counts only for the version their PDS has.
    const indexed = await index.read(did, PROFILE_COLLECTION, MAIN_PAGE, true, true);
    if (indexed.state === "found" && indexed.cid === cid) return isAvatarGone(over, file, indexed) ? "yes" : "no";
    // The index has another version: this one is old when it has everything up to it, or the repo is behind.
    const head = await publicRepo.latestCommit(did);
    if (!head.ok || head.rev === undefined || indexed.state === "unavailable") return "untold";
    const { repo } = await narrowings.known(did);
    const old = repo !== null && (head.rev < repo.newest || (repo.reached !== null && head.rev <= repo.reached));
    return old ? "yes" : "untold";
  };
  /** Commits the member's profile as it is, with the avatar they chose again just now, so that it is seen being written. */
  const commitProfile = async (did: Did) => {
    const head = await publicRepo.latestCommit(did);
    if (!head.ok) return head;
    const done = await commitProfileAsIs(publicRepo, did, head.cid);
    if (done === undefined) return { ok: false, failure: "conflict" } as const;
    if (done.ok) return done;
    return { ok: false, failure: done.failure === "unconfirmed" ? "pds_unreachable" : done.failure } as const;
  };
  const now = () => new Date().toISOString();
  const { active } = createInactiveAccounts(pool);
  const pages = createProfileVisibility({
    store: publicRepos === undefined ? pageCards.public : readWithoutGrant(pageCards.public, publicRepos),
    facts: leasedFacts(pageLease, facts),
    narrowings,
    active,
    ...(publicProfiles === undefined ? {} : { shownLevel: (did, card) => publicProfiles.shownLevel(did, card) }),
    now,
  });
  const audienceStores = {
    followers: guardedSpace(AUDIENCE_SPACES.followers),
    friends: guardedSpace(AUDIENCE_SPACES.friends),
    chosen: guardedSpace(AUDIENCE_SPACES.chosen),
  };
  const unpublished = createPageUnpublished(pool);
  /** The caller holds the page's lease, as for every function here. */
  const copies = recordedCopies({
    unpublished,
    active,
    withdraw: async (did) => (await withdrawAudience(did, audienceStores)) && pageLease.held(),
    // As the private page has them, each held to the member's unfinished changes.
    publish: async (did) => {
      if (!pageLease.held()) return false;
      const published = await publishPage(did, {
        pages,
        narrowings,
        private: createSpaceCardRepo(pdsCall, PRIVATE_SPACE, pageLease.spaces),
        audiences: audienceStores,
        refuseLate: async () => {
          const turn = pageLease.spaces();
          return (turn !== undefined && settledTurns.has(turn)) || privateCards.refuseLate(did);
        },
        active,
      });
      if (!published) log.warn("page.audience_unpublished");
      return published && pageLease.held();
    },
    moveLoose: async (did, known) => {
      const moved = await moveLoosePictures({ stores: pageCards, files, narrowings }, did, known);
      const { ended, unproven, stays, unfit, unread } = moved;
      if (unproven > 0) log.warn("page.pictures_public", { reason: ended, count: unproven });
      if (stays > 0) log.warn("page.pictures_public", { reason: "stays", count: stays });
      return { ended: pageLease.held() ? ended : "later", unfit, unread };
    },
    loose: (did, last) => loosePictures({ stores: pageCards, narrowings }, did, last),
  });
  const moves: CardMoves = {
    stores: pageCards,
    files,
    narrowings,
    withdraw: copies.withdraw,
    expect: copies.expect,
    now,
    held: pageLease.held,
  };
  return {
    pages,
    narrowings,
    unpublished,
    copies,
    /** Its plain `run` is not here: a turn that writes cards stops once the member chooses again who sees the page. */
    pageLease,
    /** The turns every change to the page's cards, pictures and copies runs in. */
    levelTurns: { run: levels.run, choose: levels.choose, held: pageLease.held },
    /** For the page's other records: a write goes only while the page's lease is held. */
    leasedCall: pdsCall,
    mayWriteOther,
    /** The member's profile as they see and edit it. */
    profileStore: withoutGoneAvatar(profiles, avatarGone, commitProfile),
    pageCards,
    pageChanges: createPageChanges(pool),
    dropAvatar,
    /** Finishes the page's unfinished changes and moves each card whose place no longer matches. */
    finishPage: (did: Did): Promise<PageFinished> => finishPage({ moves, pages, ...copies, active, dropAvatar }, did),
    /** Its part that needs no grant, for a member who is signed in nowhere. */
    confirmPage: (did: Did) => confirmPage({ moves, pages, ...copies }, did),
  };
}

type PageCardDeps = Pick<Stores, "pdsCall" | "facts"> &
  Parameters<typeof wirePageLease>[0] & {
    /** For the page job, which has no member at hand to sign in again: pages are read without a grant too. */
    readonly publicRepos?: PublicRepos;
    /** For the API, where members choose who sees their page: the page job never does. */
    readonly publicProfiles?: Pick<Stores["publicProfiles"], "shownLevel">;
    /** How long one turn on a page may last and be waited for; left out, a member's save's. */
    readonly leaseTimes?: LeaseTimes;
    /** When a choice of who sees the page stops and is answered; left out, before web gives the request up. */
    readonly levelTimes?: LevelTimes;
  };
export type PageCards = ReturnType<typeof wirePageCards>;
