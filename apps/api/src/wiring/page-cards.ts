// A page's level and the cards it places: each card store is guarded by the page's lock, and moving cards reads their
// pictures through the upload's check, so a picture Ozone refused stays where it is. The API and the graph worker
// (graph-worker.ts) move cards with these same pieces.
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { createPageStore, type PublicRepos, readWithoutGrant } from "../libs/atproto/pds/page-store.ts";
import { createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createPageChanges } from "../libs/postgres/page-changes.ts";
import type { AuthzFacts } from "../domains/authz/index.ts";
import type { Did } from "../domains/identity/index.ts";
import { pictureFiles, rehomeCards } from "../domains/page/card-visibility.ts";
import { createProfileVisibility } from "../domains/profile/operations.ts";
import { readOwnedDocuments } from "../domains/page/own-documents.ts";
import { createPageLease } from "../domains/page/page-lease.ts";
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

export function wirePageCards(
  { log, pool, pageLockPool, pdsCall, facts, publicRepos }: PageCardDeps,
  { libraryImages, privateImages }: Pick<Images, "libraryImages" | "privateImages">,
) {
  const pageLease = createPageLease((did, work, onLost) =>
    withAdvisoryLock({ pool: pageLockPool, log }, LockNamespace.pageAudience, did, work, { keepAlive: true, onLost }),
  );
  const pageCards = {
    public: pageLease.guard(createCardRepo(pdsCall)),
    private: pageLease.guard(createSpaceCardRepo(pdsCall)),
  };
  const pageStore = createPageStore(pdsCall);
  const files = pictureFiles({ public: libraryImages.read, private: privateImages.read });
  return {
    pages: createProfileVisibility({
      store: publicRepos === undefined ? pageStore : readWithoutGrant(pageStore, publicRepos),
      facts: leasedFacts(pageLease, facts),
      now: () => new Date().toISOString(),
    }),
    pageLease,
    pageCards,
    pageChanges: createPageChanges(pool),
    /** Caller holds the page's lock: moves each card whose place no longer matches the page's level; answers how many stayed. */
    moveCards: (did: Did) => rehomeCards(pageCards, did, new Date().toISOString(), files, readOwnedDocuments),
  };
}

type PageCardDeps = Pick<Stores, "log" | "pool" | "pageLockPool" | "pdsCall" | "facts"> & {
  /** For the graph worker, which has no member at hand to sign in again: pages are read without a grant too. */
  readonly publicRepos?: PublicRepos;
};
export type PageCards = ReturnType<typeof wirePageCards>;
