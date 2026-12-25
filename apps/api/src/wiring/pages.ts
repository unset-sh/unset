// Members' pages: the profile and its avatar, the page's level and the audiences' copies of it, its cards and styles,
// and whether search and AI may list it. Every write to a page holds that page's lease (shared/documents/page-lease.ts).
import { createWebpUpload } from "../libs/atproto/pds/blob-upload.ts";
import { createRecordStore } from "../libs/atproto/pds/record-store.ts";
import { createPrivatePages, createPrivateSpace } from "../libs/atproto/pds/space-repo.ts";
import { createDiscoverabilityStore } from "../libs/postgres/discoverability-store.ts";
import type { Did } from "../shared/identity/index.ts";
import { createDiscoverability } from "../modules/profile/discoverability/discoverability.ts";
import { createProfiles } from "../modules/profile/operations.ts";
import { createStyles, STYLE_COLLECTION, STYLE_KEY } from "../shared/documents/style.ts";
import { createVersionedRecord } from "../shared/documents/record-store.ts";
import type { Images } from "./images.ts";
import type { PageCards } from "./page-cards.ts";
import type { PageJob } from "./page-job.ts";
import type { PluginWiring } from "./plugins.ts";
import type { Stores } from "./stores.ts";
import type { Uploads } from "./uploads.ts";

export function wirePages(
  { config, log, pool, pdsCall, identity, publicProfiles, publicPages }: Stores,
  { libraryImages, privateImages }: Images,
  { images }: Uploads,
  {
    pages,
    narrowings,
    pageLease,
    levelTurns,
    leasedCall,
    mayWriteOther,
    pageCards,
    pageChanges,
    finishPage,
    copies,
    dropAvatar,
    profileStore,
  }: PageCards,
  { raisePluginEvent }: PluginWiring,
  pageJob: Pick<PageJob, "prompt">,
) {
  const profiles = createProfiles({
    store: profileStore,
    handleOf: async (did) => {
      const verdict = await identity.handleOf(did);
      return verdict.status === "verified" ? verdict.handle : undefined;
    },
    now: () => new Date().toISOString(),
    privateSpace: createPrivateSpace(pdsCall),
    official: (did) => config.OFFICIAL_ACCOUNTS.includes(did),
    // A chosen avatar is a picture draft, sent to the member's PDS as a card's picture is.
    pictures: {
      draft: (did, id) => images.draft(did, id),
      upload: createWebpUpload(leasedCall),
    },
  });
  // Search and AI: the member's choices in Postgres; a page counts as public for the listing when the member's own
  // repo has a profile and says so, read as a signed-out visitor reads it, and a visitor may read it.
  const discoverability = createDiscoverability({
    store: createDiscoverabilityStore(pool),
    pageVisibility: (did) => publicProfiles.pageVisibility(did),
    hasProfile: (did) => publicProfiles.hasProfile(did),
    openToVisitors: (dids) => publicPages.openToVisitors(dids),
    handleOf: identity.handleOf,
  });
  const styles = createStyles(
    pageCards.public,
    createVersionedRecord(createRecordStore(pdsCall, { collection: STYLE_COLLECTION, rkey: STYLE_KEY })),
  );
  const profileChanged = (did: Did): void => raisePluginEvent(did, "sh.unset.plugin.event.profileChanged", new Date());
  /** Leaves what a request could not finish to the page job: the row first, then the prompt. */
  const queuePageChange = (did: Did): Promise<void> =>
    pageChanges.enqueue(did).then(
      () => pageJob.prompt(did),
      () => log.warn("page.retry_unqueued"),
    );
  /** What fails here stays owed to the audiences, and the page job publishes it. */
  const publishAudiences = async (did: Did): Promise<boolean> => {
    const published = await copies.publish(did);
    if (!published || (await copies.owed(did).catch(() => true))) await queuePageChange(did);
    return published;
  };
  /** Caller holds the page's lease: brings the authorizer, each card's place and the unfinished changes up to date. */
  const settlePage = async (did: Did): Promise<void> => {
    if ((await finishPage(did)) !== "done" || !pageLease.held()) await queuePageChange(did);
  };
  return {
    pages,
    publishAudiences,
    settlePage,
    runPageMutation: levelTurns.run,
    routes: {
      profiles: {
        ...profiles,
        edit: async (...args: Parameters<typeof profiles.edit>) => {
          const edited = await pageLease.within(args[0], async () =>
            (await mayWriteOther(args[0]))
              ? profiles.edit(...args)
              : ({ ok: false, reason: "pds_unreachable" } as const),
          );
          if (edited.ok) profileChanged(args[0]);
          return edited;
        },
      },
      dropAvatar: async (did: Did, file: string) => {
        const result = await dropAvatar(did, file);
        if (result.ok && result.dropped) profileChanged(did);
        return result;
      },
      publicProfiles,
      audiences: {
        publish: publishAudiences,
        withdraw: copies.withdraw,
        expect: copies.expect,
        picturesLeft: copies.picturesLeft,
        lastTry: copies.lastTry,
        ...levelTurns,
      },
      // Choosing a look writes to the page, so it waits its turn as every other change to it does. The look and the
      // profile are public on a closed page too, so closing it does not stop them.
      styles: {
        ...styles,
        edit: (...args: Parameters<typeof styles.edit>) => pageLease.within(args[0], () => styles.edit(...args)),
      },
      privatePages: createPrivatePages(pdsCall),
      privateImages,
      pageChanges: { enqueue: queuePageChange },
      pages: {
        ...pages,
        sync: (did: Did) => (!pageLease.held() ? Promise.resolve(false) : pages.sync(did)),
        set: (...args: Parameters<typeof pages.set>) =>
          !pageLease.held() ? Promise.resolve({ ok: false, reason: "pds_unreachable" } as const) : pages.set(...args),
      },
      discoverability,
      narrowings,
      shownLevel: (did: Did, card: string) => publicProfiles.shownLevel(did, card),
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
