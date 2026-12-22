// Members' pages: the profile and its avatar, the page's level and the audiences' copies of it, its cards and styles,
// and whether search and AI may list it. Every write to a page holds that page's lease (domains/page/page-lease.ts).
import { createProfileStore } from "../libs/atproto/pds/profile-store.ts";
import { createPictureUpload, createWebpUpload } from "../libs/atproto/pds/blob-upload.ts";
import { createRecordStore } from "../libs/atproto/pds/record-store.ts";
import { createPrivatePages, createSpaceCardRepo } from "../libs/atproto/pds/space-repo.ts";
import { drawAvatar } from "../libs/avatar/draw.ts";
import { createDiscoverabilityStore } from "../libs/postgres/discoverability-store.ts";
import type { Did } from "../domains/identity/index.ts";
import { AUDIENCE_SPACES, publishAudience, withdrawAudience } from "../domains/profile/audience.ts";
import { createDiscoverability } from "../domains/profile/discoverability.ts";
import { createProfiles } from "../domains/profile/operations.ts";
import { createStyles, STYLE_COLLECTION, STYLE_KEY } from "../domains/profile/style.ts";
import type { Images } from "./images.ts";
import type { PageCards } from "./page-cards.ts";
import type { PluginWiring } from "./plugins.ts";
import type { Stores } from "./stores.ts";
import type { Uploads } from "./uploads.ts";

export function wirePages(
  { config, log, pool, pdsCall, handles, publicProfiles, publicPages }: Stores,
  { libraryImages, privateImages }: Images,
  { images }: Uploads,
  { pages, pageLease, pageCards, pageChanges, moveCards }: PageCards,
  { raisePluginEvent }: PluginWiring,
) {
  const profiles = createProfiles({
    store: createProfileStore(pdsCall),
    handleOf: async (did) => {
      const verdict = await handles.verifyHandle(did);
      return verdict.status === "verified" ? verdict.handle : undefined;
    },
    now: () => new Date().toISOString(),
    official: (did) => config.OFFICIAL_ACCOUNTS.includes(did),
    // The generated avatar a first save adds. A failure saves the edit without it; the line names the reason, no member.
    avatar: {
      draw: drawAvatar,
      upload: createPictureUpload(pdsCall),
      skipped: (reason) => log.warn("profile.avatar_skipped", { reason }),
    },
    // A chosen avatar is a picture draft, sent to the member's PDS as a card's picture is.
    pictures: {
      draft: (did, id) => images.draft(did, id),
      upload: createWebpUpload(pdsCall),
    },
  });
  // Search and AI: the member's choices in Postgres; a page counts as public for the listing when the member's own
  // repo says so, read as a signed-out visitor reads it, and a visitor may read it.
  const discoverability = createDiscoverability({
    store: createDiscoverabilityStore(pool),
    pageVisibility: (did) => publicProfiles.pageVisibility(did),
    openToVisitors: (dids) => publicPages.openToVisitors(dids),
    handleOf: (did) => handles.verifyHandle(did),
  });
  const audienceStores = {
    followers: pageLease.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.followers)),
    friends: pageLease.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.friends)),
    chosen: pageLease.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.chosen)),
  };
  /** Caller holds the same owner lock for a source mutation or sign-in backfill. */
  const publishAudiences = async (did: Did): Promise<boolean> => {
    const level = await pages.get(did);
    if (!level.ok) return false;
    const published = await publishAudience(did, level.visibility, {
      private: createSpaceCardRepo(pdsCall),
      audiences: audienceStores,
      currentVisibility: async () => {
        const current = await pages.get(did);
        return current.ok ? current.visibility : null;
      },
    });
    if (!published) log.warn("page.audience_unpublished");
    return published && pageLease.held();
  };
  /** Has the graph worker move again the cards a level change left in the wrong place. */
  const queuePageChange = (did: Did): Promise<void> =>
    pageChanges.enqueue(did).catch(() => log.warn("page.retry_unqueued"));
  /** Caller holds the page's lock: moves each card whose place no longer matches the page's level. */
  const rehomePage = async (did: Did): Promise<void> => {
    const unmoved = await moveCards(did);
    if (unmoved > 0) await queuePageChange(did);
  };
  return {
    pages,
    publishAudiences,
    rehomePage,
    runPageMutation: pageLease.run,
    routes: {
      profiles: {
        ...profiles,
        edit: async (...args: Parameters<typeof profiles.edit>) => {
          if (!pageLease.held()) return { ok: false, reason: "pds_unreachable" } as const;
          const edited = await profiles.edit(...args);
          if (edited.ok) {
            const at = new Date().toISOString();
            raisePluginEvent(args[0], "sh.unset.plugin.event.profileChanged", { at }, at);
          }
          return edited;
        },
      },
      publicProfiles,
      audiences: {
        publish: publishAudiences,
        withdraw: async (did: Did) => {
          const withdrawn = await withdrawAudience(did, audienceStores);
          return withdrawn && pageLease.held();
        },
        run: pageLease.run,
      },
      styles: createStyles(
        createRecordStore(pdsCall, {
          collection: STYLE_COLLECTION,
          rkey: STYLE_KEY,
        }),
        () => new Date().toISOString(),
      ),
      privatePages: createPrivatePages(pdsCall),
      privateImages,
      pageChanges: { enqueue: queuePageChange },
      pages: {
        ...pages,
        sync: (did: Did) => (!pageLease.held() ? Promise.resolve(false) : pages.sync(did)),
        set: (did: Did, visibility: Parameters<typeof pages.set>[1]) =>
          !pageLease.held()
            ? Promise.resolve({ ok: false, reason: "pds_unreachable" } as const)
            : pages.set(did, visibility),
      },
      discoverability,
      cards: pageCards.public,
      privateCards: pageCards.private,
      images,
      libraryImages,
      recordVersion: (did: Did, collection: string, rkey: string) =>
        publicProfiles.recordVersion(did, collection, rkey),
    },
  };
}

export type PageWiring = ReturnType<typeof wirePages>;
