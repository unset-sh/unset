// A page's level and the cards it places: each card store is guarded by the page's lock, and moving cards reads their
// pictures through the upload's check, so a picture Ozone refused stays where it is. The API and the graph worker
// (graph-worker.ts) move cards with these same pieces.
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { type PublicRepos, readWithoutGrant } from "../libs/atproto/pds/page-store.ts";
import { createSpaceCardRepo, type SpaceType } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { AuthzFacts } from "../domains/authz/index.ts";
import type { Did } from "../domains/identity/index.ts";
import { type CardMoves, pictureFiles } from "../domains/page/card-visibility.ts";
import { finishPage, type PageFinished } from "../domains/page/finish-narrowings.ts";
import { AUDIENCE_SPACES, publishPage, withdrawAudience } from "../domains/profile/audience.ts";
import { createProfileVisibility } from "../domains/profile/operations.ts";
import { createPageLease } from "../domains/page/page-lease.ts";
import { dropAvatarIn, type PictureDeletion } from "../domains/profile/picture-deletion.ts";
import { createProfileStore } from "../libs/atproto/pds/profile-store.ts";
import type { Images } from "./images.ts";
import type { Stores } from "./stores.ts";

/**
 * `facts` as a page change may use them: a page is read as of now, and its level recorded, only while its lock is held.
 * Whoever has the lock next may be narrowing the page, and a level read after theirs would win over it.
 */
export const leasedFacts = <F extends Pick<AuthzFacts, "readingNow" | "recordProfileVisibility">>(
  lease: Pick<ReturnType<typeof createPageLease>, "only">,
  facts: F,
): F => ({
  ...facts,
  readingNow: lease.only(() => facts.readingNow()),
  recordProfileVisibility: lease.only((...level: Parameters<AuthzFacts["recordProfileVisibility"]>) =>
    facts.recordProfileVisibility(...level),
  ),
});

/** One writer at a time for a page, in every process: a member's, by their DID, or a community's tab. */
export const wirePageLease = ({ log, pageLockPool }: Pick<Stores, "log" | "pageLockPool">) =>
  createPageLease((name, work, onLost) =>
    withAdvisoryLock({ pool: pageLockPool, log }, LockNamespace.pageAudience, name, work, { keepAlive: true, onLost }),
  );

export function wirePageCards(
  { log, pool, pageLockPool, pdsCall, facts, publicRepos, publicProfiles }: PageCardDeps,
  { libraryImages, privateImages }: Pick<Images, "libraryImages" | "privateImages">,
) {
  const pageLease = wirePageLease({ log, pageLockPool });
  const guardedSpace = (type: SpaceType) =>
    pageLease.guard(createSpaceCardRepo(pdsCall, type, () => log.warn("pds.space_unfenced")));
  const files = pictureFiles({ public: libraryImages.read, private: privateImages.read });
  const recorded = createPageNarrowings(pool);
  const narrowings = { ...recorded, begin: pageLease.only(recorded.begin) };
  const pageCards = { public: pageLease.guard(createCardRepo(pdsCall)), private: guardedSpace(PRIVATE_SPACE) };
  const profiles = createProfileStore(pdsCall);
  const dropAvatar: PictureDeletion["dropAvatar"] = async (did, file) =>
    pageLease.held() ? dropAvatarIn(profiles)(did, file) : { ok: false, reason: "pds_unreachable" };
  const now = () => new Date().toISOString();
  const pages = createProfileVisibility({
    store: publicRepos === undefined ? pageCards.public : readWithoutGrant(pageCards.public, publicRepos),
    facts: leasedFacts(pageLease, facts),
    narrowings,
    ...(publicProfiles === undefined ? {} : { shownLevel: (did, card) => publicProfiles.shownLevel(did, card) }),
    now,
  });
  const audienceStores = {
    followers: guardedSpace(AUDIENCE_SPACES.followers),
    friends: guardedSpace(AUDIENCE_SPACES.friends),
    chosen: guardedSpace(AUDIENCE_SPACES.chosen),
  };
  /** Caller holds the page's lock, as for every function here: takes each audience's copies away. */
  const withdrawAudiences = async (did: Did): Promise<boolean> =>
    (await withdrawAudience(did, audienceStores)) && pageLease.held();
  /** The audiences' copies as the private page has them, each held to the member's unfinished changes. */
  const publishAudiences = async (did: Did): Promise<boolean> => {
    const published = await publishPage(did, {
      pages,
      narrowings,
      private: createSpaceCardRepo(pdsCall),
      audiences: audienceStores,
    });
    if (!published) log.warn("page.audience_unpublished");
    return published && pageLease.held();
  };
  const moves: CardMoves = { stores: pageCards, files, narrowings, withdraw: withdrawAudiences, now };
  return {
    pages,
    narrowings,
    withdrawAudiences,
    publishAudiences,
    pageLease,
    pageCards,
    pageChanges: createPageChanges(pool),
    dropAvatar,
    /** Finishes the page's unfinished changes and moves each card whose place no longer matches. */
    finishPage: (did: Did): Promise<PageFinished> =>
      finishPage({ moves, pages, publish: publishAudiences, dropAvatar }, did),
  };
}

type PageCardDeps = Pick<Stores, "log" | "pool" | "pageLockPool" | "pdsCall" | "facts"> & {
  /** For the graph worker, which has no member at hand to sign in again: pages are read without a grant too. */
  readonly publicRepos?: PublicRepos;
  /** For the API, where members choose who sees their page: the graph worker never does. */
  readonly publicProfiles?: Pick<Stores["publicProfiles"], "shownLevel">;
};
export type PageCards = ReturnType<typeof wirePageCards>;
