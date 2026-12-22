// A page's level and the cards it places: each card store is guarded by the page's lock, and moving cards reads their
// pictures through the upload's check, so a picture Ozone refused stays where it is. The API and the graph worker
// (graph-worker.ts) move cards with these same pieces.
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import { createPageNarrowings } from "../libs/postgres/page-narrowings.ts";
import type { Did } from "../domains/identity/index.ts";
import { type CardMoves, pictureFiles } from "../domains/page/card-visibility.ts";
import { finishPage } from "../domains/page/finish-narrowings.ts";
import { AUDIENCE_SPACES, publishPage, withdrawAudience } from "../domains/profile/audience.ts";
import { createProfileVisibility } from "../domains/profile/operations.ts";
import { readOwnedDocuments } from "../domains/page/own-documents.ts";
import { createPageLease } from "../domains/page/page-lease.ts";
import type { ProfileVisibility } from "../domains/authz/index.ts";
import type { Images } from "./images.ts";
import type { Stores } from "./stores.ts";

export function wirePageCards(
  { log, pool, pageLockPool, pdsCall, facts }: PageCardDeps,
  { libraryImages, privateImages }: Pick<Images, "libraryImages" | "privateImages">,
) {
  const pageLease = createPageLease((did, work, onLost) =>
    withAdvisoryLock({ pool: pageLockPool, log }, LockNamespace.pageAudience, did, work, { keepAlive: true, onLost }),
  );
  const pageCards = {
    public: pageLease.guard(createCardRepo(pdsCall)),
    private: pageLease.guard(createSpaceCardRepo(pdsCall)),
  };
  const files = pictureFiles({ public: libraryImages.read, private: privateImages.read });
  const recorded = createPageNarrowings(pool);
  const narrowings = { ...recorded, begin: pageLease.only(recorded.begin) };
  const now = () => new Date().toISOString();
  const pages = createProfileVisibility({
    store: pageCards.public,
    facts: {
      recordProfileVisibility: pageLease.only((did: Did, level: ProfileVisibility) =>
        facts.recordProfileVisibility(did, level),
      ),
    },
    narrowings,
    now,
  });
  const audienceStores = {
    followers: pageLease.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.followers)),
    friends: pageLease.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.friends)),
    chosen: pageLease.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.chosen)),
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
    /** Finishes the page's unfinished changes and moves each card whose place no longer matches; false when some is left. */
    finishPage: async (did: Did): Promise<boolean> =>
      (await finishPage({ moves, pages, read: readOwnedDocuments, publish: publishAudiences }, did)) &&
      pageLease.held(),
  };
}

type PageCardDeps = Pick<Stores, "log" | "pool" | "pageLockPool" | "pdsCall" | "facts">;
export type PageCards = ReturnType<typeof wirePageCards>;
