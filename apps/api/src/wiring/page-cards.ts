// A page's level and the cards it places: each card store is guarded by the page's lease, and moving cards reads their
// pictures through the upload's check, so a picture Ozone refused stays where it is. The API's requests and its page job
// (page-job.ts) move cards with these same pieces.
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { PRIVATE_SPACE } from "../libs/atproto/oauth/scopes.ts";
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import { type PublicRepos, readWithoutGrant } from "../libs/atproto/pds/page-store.ts";
import { createSpaceCardRepo, type SpaceType } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import { createPageUnpublished } from "../libs/postgres/page-unpublished.ts";
import { leaseOn, type LeaseTimes } from "../libs/postgres/work-lease.ts";
import type { AuthzFacts } from "../domains/authz/index.ts";
import type { Did } from "../domains/identity/index.ts";
import { type CardMoves, pictureFiles } from "../domains/page/card-visibility.ts";
import { confirmPage, finishPage, type PageFinished } from "../domains/page/finish-narrowings.ts";
import { AUDIENCE_SPACES, publishPage, withdrawAudience } from "../domains/profile/audience.ts";
import { recordedCopies } from "../domains/profile/copies.ts";
import { createProfileVisibility } from "../domains/profile/operations.ts";
import { createPageLease } from "../domains/page/page-lease.ts";
import { dropAvatarIn, type PictureDeletion } from "../domains/profile/picture-deletion.ts";
import { createProfileStore } from "../libs/atproto/pds/profile-store.ts";
import type { Images } from "./images.ts";
import type { Stores } from "./stores.ts";

/**
 * `facts` as a page change may use them: a page is read as of now, and its level recorded, only while its lease is held.
 * Whoever has the lease next may be narrowing the page, and a level read after theirs would win over it.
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

/** A save may move pictures between a member's places, each in calls to their PDS. */
const SAVE_MS = 2 * 60_000;

/** One writer at a time for a page, in every process: a member's, by their DID, or a community's tab. */
export const wirePageLease = (
  { log, lockPool }: Pick<Stores, "log" | "lockPool">,
  times: LeaseTimes = { totalMs: SAVE_MS },
) => createPageLease(leaseOn({ pool: lockPool, log }, LockNamespace.pageAudience, times));

export function wirePageCards(
  { log, pool, lockPool, pdsCall: unleased, facts, publicRepos, publicProfiles, leaseTimes }: PageCardDeps,
  { libraryImages, privateImages }: Pick<Images, "libraryImages" | "privateImages">,
) {
  const pageLease = wirePageLease({ log, lockPool }, leaseTimes);
  // The guard stops a store before it starts; this, each request that writes, after what the store reads first.
  const pdsCall = underLease(unleased, pageLease);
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
  const unpublished = createPageUnpublished(pool);
  /** The caller holds the page's lease, as for every function here. */
  const copies = recordedCopies({
    unpublished,
    withdraw: async (did) => (await withdrawAudience(did, audienceStores)) && pageLease.held(),
    // As the private page has them, each held to the member's unfinished changes.
    publish: async (did) => {
      const published = await publishPage(did, {
        pages,
        narrowings,
        private: createSpaceCardRepo(pdsCall),
        audiences: audienceStores,
      });
      if (!published) log.warn("page.audience_unpublished");
      return published && pageLease.held();
    },
  });
  const moves: CardMoves = { stores: pageCards, files, narrowings, withdraw: copies.withdraw, now };
  return {
    pages,
    narrowings,
    unpublished,
    copies,
    pageLease,
    /** For the page's other records: a write goes only while the page's lease is held. */
    leasedCall: pdsCall,
    pageCards,
    pageChanges: createPageChanges(pool),
    dropAvatar,
    /** Finishes the page's unfinished changes and moves each card whose place no longer matches. */
    finishPage: (did: Did): Promise<PageFinished> => finishPage({ moves, pages, ...copies, dropAvatar }, did),
    /** Its part that needs no grant, for a member who is signed in nowhere. */
    confirmPage: (did: Did) => confirmPage({ moves, pages, ...copies }, did),
  };
}

type PageCardDeps = Pick<Stores, "log" | "pool" | "lockPool" | "pdsCall" | "facts"> & {
  /** For the page job, which has no member at hand to sign in again: pages are read without a grant too. */
  readonly publicRepos?: PublicRepos;
  /** For the API, where members choose who sees their page: the page job never does. */
  readonly publicProfiles?: Pick<Stores["publicProfiles"], "shownLevel">;
  /** How long one turn on a page may last and be waited for; left out, a member's save's. */
  readonly leaseTimes?: LeaseTimes;
};
export type PageCards = ReturnType<typeof wirePageCards>;
