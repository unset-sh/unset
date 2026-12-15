// Test support: internal API dependencies whose every operation fails the test if called, so a test names only what
// it uses.
import type { ImageUploads } from "../../domains/image/upload.ts";
import type { Authorizer } from "../../domains/authz/index.ts";
import type { CardRepo } from "../../domains/page/card-repo.ts";
import { CARD_COLLECTION, cardRefs } from "../../domains/page/public-page.ts";
import type { Did } from "../../domains/identity/index.ts";
import type { AccountsPort } from "../../modules/account/contracts.ts";
import type { ChatPort } from "../../modules/chat/contracts.ts";
import type { ConfirmationsPort } from "../../modules/confirmation/contracts.ts";
import type { DiscoverabilityPort } from "../../modules/discoverability/contracts.ts";
import type { LibraryImagesPort, PrivateImagesPort } from "../../modules/images/contracts.ts";
import type { NotificationsPort } from "../../modules/notifications/service.ts";
import type { PagesPort } from "../../modules/page/contracts.ts";
import type { PasskeysPort } from "../../modules/passkey/contracts.ts";
import type { ProfilesPort, PrivatePagesPort, PublicProfilesPort } from "../../modules/profile/contracts.ts";
import type { SessionsPort } from "../../modules/session/contracts.ts";
import type { InternalApiDeps } from "./internal-api.ts";

const unused = (name: string) => () => {
  throw new Error(`test called ${name}, which it did not provide`);
};

/** The page's cards as a PDS would list them, from the repo's own `loadPage` and `loadCard`. */
async function listedCards(repo: CardRepo, did: Did, collection: string) {
  if (collection !== CARD_COLLECTION) return { ok: true as const, records: [] };
  const page = await repo.loadPage(did);
  if (!page.ok) return page;
  const records = [];
  for (const ref of cardRefs(did, page.value)) {
    const card = await repo.loadCard(did, ref.rkey);
    if (card.ok && card.cid !== null) records.push({ rkey: ref.rkey, cid: card.cid, value: card.value });
  }
  return { ok: true as const, records };
}

export const WEB_ORIGIN = "http://127.0.0.1:8080";

export function testDeps(
  overrides: Partial<
    Omit<
      InternalApiDeps,
      | "sessions"
      | "accounts"
      | "profiles"
      | "publicProfiles"
      | "privatePages"
      | "pages"
      | "discoverability"
      | "cards"
      | "privateCards"
      | "images"
      | "libraryImages"
      | "privateImages"
      | "passkeys"
      | "confirmations"
      | "notifications"
      | "chat"
      | "authorizer"
    >
  > & {
    sessions?: Partial<SessionsPort>;
    confirmations?: Partial<ConfirmationsPort>;
    accounts?: Partial<AccountsPort>;
    profiles?: Partial<ProfilesPort>;
    publicProfiles?: Partial<PublicProfilesPort>;
    privatePages?: Partial<PrivatePagesPort>;
    pages?: Partial<PagesPort>;
    discoverability?: Partial<DiscoverabilityPort>;
    cards?: Partial<CardRepo>;
    privateCards?: Partial<CardRepo>;
    images?: Partial<ImageUploads>;
    libraryImages?: Partial<LibraryImagesPort>;
    privateImages?: Partial<PrivateImagesPort>;
    passkeys?: Partial<PasskeysPort>;
    notifications?: Partial<NotificationsPort>;
    chat?: Partial<ChatPort>;
    authorizer?: Partial<Authorizer>;
  } = {},
) {
  const sessions: SessionsPort = {
    start: unused("sessions.start"),
    create: unused("sessions.create"),
    complete: unused("sessions.complete"),
    current: unused("sessions.current"),
    email: unused("sessions.email"),
    legal: unused("sessions.legal"),
    acceptLegal: unused("sessions.acceptLegal"),
    signOut: unused("sessions.signOut"),
    list: unused("sessions.list"),
    end: unused("sessions.end"),
    endOthers: unused("sessions.endOthers"),
    ...overrides.sessions,
  };
  const accounts: AccountsPort = {
    delete: unused("accounts.delete"),
    ...overrides.accounts,
  };
  const profiles: ProfilesPort = {
    get: unused("profiles.get"),
    edit: unused("profiles.edit"),
    ...overrides.profiles,
  };
  const publicProfiles: PublicProfilesPort = {
    read: unused("publicProfiles.read"),
    ...overrides.publicProfiles,
  };
  const privatePages: PrivatePagesPort = {
    read: unused("privatePages.read"),
    ...overrides.privatePages,
  };
  const pages: PagesPort = {
    get: unused("pages.get"),
    set: unused("pages.set"),
    sync: unused("pages.sync"),
    ...overrides.pages,
  };
  const discoverability: DiscoverabilityPort = {
    get: unused("discoverability.get"),
    save: unused("discoverability.save"),
    listed: unused("discoverability.listed"),
    ...overrides.discoverability,
  };
  const cards: CardRepo = {
    latestCommit: unused("cards.latestCommit"),
    loadPage: unused("cards.loadPage"),
    loadCard: unused("cards.loadCard"),
    listRecords: (did, collection) => listedCards(cards, did, collection),
    allocateRkey: unused("cards.allocateRkey"),
    uploadPicture: unused("cards.uploadPicture"),
    recordCid: unused("cards.recordCid"),
    applyWrites: unused("cards.applyWrites"),
    ...overrides.cards,
  };
  // No personal space unless a test gives one: no private cards.
  const privateCards: CardRepo = {
    latestCommit: unused("privateCards.latestCommit"),
    loadPage: () => Promise.resolve({ ok: true, value: null }),
    loadCard: unused("privateCards.loadCard"),
    listRecords: (did, collection) => listedCards(privateCards, did, collection),
    allocateRkey: unused("privateCards.allocateRkey"),
    uploadPicture: unused("privateCards.uploadPicture"),
    recordCid: unused("privateCards.recordCid"),
    applyWrites: unused("privateCards.applyWrites"),
    ...overrides.privateCards,
  };
  const images: ImageUploads = {
    open: false,
    upload: unused("images.upload"),
    reuse: unused("images.reuse"),
    draft: unused("images.draft"),
    ...overrides.images,
  };
  const libraryImages: LibraryImagesPort = {
    read: unused("libraryImages.read"),
    readAvatar: unused("libraryImages.readAvatar"),
    ...overrides.libraryImages,
  };
  const privateImages: PrivateImagesPort = {
    read: unused("privateImages.read"),
    ...overrides.privateImages,
  };
  const passkeys: PasskeysPort = {
    list: unused("passkeys.list"),
    stepUp: unused("passkeys.stepUp"),
    gate: unused("passkeys.gate"),
    takeStepUp: unused("passkeys.takeStepUp"),
    startAssertion: unused("passkeys.startAssertion"),
    finishAssertion: unused("passkeys.finishAssertion"),
    takeChatReset: unused("passkeys.takeChatReset"),
    startRegistration: unused("passkeys.startRegistration"),
    finishRegistration: unused("passkeys.finishRegistration"),
    rename: unused("passkeys.rename"),
    remove: unused("passkeys.remove"),
    ...overrides.passkeys,
  };
  const confirmations: ConfirmationsPort = {
    methods: unused("confirmations.methods"),
    startAuthenticator: unused("confirmations.startAuthenticator"),
    finishAuthenticator: unused("confirmations.finishAuthenticator"),
    removeAuthenticator: unused("confirmations.removeAuthenticator"),
    newBackupCodes: unused("confirmations.newBackupCodes"),
    startEmail: unused("confirmations.startEmail"),
    verifyEmail: unused("confirmations.verifyEmail"),
    removeEmail: unused("confirmations.removeEmail"),
    sendCode: unused("confirmations.sendCode"),
    confirm: unused("confirmations.confirm"),
    ...overrides.confirmations,
  };
  const notifications: NotificationsPort = {
    list: unused("notifications.list"),
    markSeen: unused("notifications.markSeen"),
    dismiss: unused("notifications.dismiss"),
    dismissUpTo: unused("notifications.dismissUpTo"),
    recordSignIn: unused("notifications.recordSignIn"),
    ...overrides.notifications,
  };
  const chat: ChatPort = {
    ticket: unused("chat.ticket"),
    contact: unused("chat.contact"),
    befriend: unused("chat.befriend"),
    count: unused("chat.count"),
    doorAsk: unused("chat.doorAsk"),
    owner: unused("chat.owner"),
    doorPasskeys: unused("chat.doorPasskeys"),
    doorVerifyPasskey: unused("chat.doorVerifyPasskey"),
    setup: unused("chat.setup"),
    doorSetup: unused("chat.doorSetup"),
    passkeys: unused("chat.passkeys"),
    forgetPasskey: unused("chat.forgetPasskey"),
    deleteHistory: unused("chat.deleteHistory"),
    name: unused("chat.name"),
    keyReset: () => Promise.resolve(null),
    endDevice: unused("chat.endDevice"),
    deleteMedia: unused("chat.deleteMedia"),
    spaceCopyStatus: unused("chat.spaceCopyStatus"),
    saveSpaceCopy: unused("chat.saveSpaceCopy"),
    readSpaceCopy: unused("chat.readSpaceCopy"),
    ...overrides.chat,
  };
  const authorizer: Authorizer = {
    may: unused("authorizer.may"),
    ready: unused("authorizer.ready"),
    ...overrides.authorizer,
  };
  return {
    ready: () => Promise.resolve(true),
    oauthClientMetadata: unused("oauthClientMetadata"),
    serviceDidDocument: () => undefined,
    signInServer: unused("signInServer"),
    searchWeb: unused("searchWeb"),
    searchCapabilities: unused("searchCapabilities"),
    searchMedia: unused("searchMedia"),
    searchPeople: unused("searchPeople"),
    linkPreview: unused("linkPreview"),
    report: unused("report"),
    serviceReports: unused("serviceReports"),
    recordVersion: unused("recordVersion"),
    found: Object.assign(unused("found"), {
      handleDomain: unused("found.handleDomain"),
    }),
    communities: unused("communities"),
    listedCommunities: unused("listedCommunities"),
    membership: {
      communitiesOf: unused("membership.communitiesOf"),
      standing: unused("membership.standing"),
      join: unused("membership.join"),
      leave: unused("membership.leave"),
      members: unused("membership.members"),
      joined: unused("membership.joined"),
      answer: unused("membership.answer"),
      setJoinPolicy: unused("membership.setJoinPolicy"),
      setAvatar: unused("membership.setAvatar"),
    },
    tabs: unused("tabs"),
    tabStore: unused("tabStore"),
    joinForms: {
      read: unused("joinForms.read"),
      write: unused("joinForms.write"),
    },
    clearRecords: unused("clearRecords"),
    exportOf: unused("exportOf"),
    deletionRequests: {
      current: unused("deletionRequests.current"),
      request: unused("deletionRequests.request"),
      cancel: unused("deletionRequests.cancel"),
      deleteWith: unused("deletionRequests.deleteWith"),
      tellDeleted: unused("deletionRequests.tellDeleted"),
    },
    webOrigin: WEB_ORIGIN,
    graphChanged: unused("graphChanged"),
    settingsChanged: unused("settingsChanged"),
    agents: {
      oauth: unused("agents.oauth"),
      mcp: unused("agents.mcp"),
      describe: unused("agents.describe"),
      consent: unused("agents.consent"),
      list: unused("agents.list"),
      disconnect: unused("agents.disconnect"),
    },
    members: { has: unused("members.has"), known: () => Promise.resolve(true) },
    // No audience space admits a viewer unless a test says so.
    audiencePages: { read: () => Promise.resolve({ ok: false, reason: "forbidden" }) },
    pageChanges: { enqueue: unused("pageChanges.enqueue") },
    // Pages are not for an audience unless a test says so: nothing to publish.
    audiences: {
      publish: () => Promise.resolve(true),
      withdraw: () => Promise.resolve(true),
      run: async (_did, operation) => operation(),
    },
    preferences: {
      get: unused("preferences.get"),
      edit: unused("preferences.edit"),
    },
    notificationSettings: {
      list: unused("notificationSettings.list"),
      edit: unused("notificationSettings.edit"),
    },
    styles: { get: unused("styles.get"), edit: unused("styles.edit") },
    // Every caller is an established member unless a test says otherwise.
    trust: {
      allow: () => Promise.resolve("ok"),
      refund: () => Promise.resolve(),
      mayMessage: () => Promise.resolve("ok"),
      newcomer: () => Promise.resolve(false),
    },
    trustStatus: {
      review: unused("trustStatus.review"),
      used: unused("trustStatus.used"),
    },
    graph: {
      // No follow or friendship unless a test says so.
      side: () => Promise.resolve({ ok: true, value: "none" }),
      sync: unused("graph.sync"),
      ask: unused("graph.ask"),
      end: unused("graph.end"),
      answer: unused("graph.answer"),
      removeFollower: unused("graph.removeFollower"),
      inbox: unused("graph.inbox"),
      chosen: unused("graph.chosen"),
      choose: unused("graph.choose"),
      safety: unused("graph.safety"),
      block: unused("graph.block"),
      unblock: unused("graph.unblock"),
      mute: unused("graph.mute"),
      hidden: unused("graph.hidden"),
    },
    bookmarks: {
      list: unused("bookmarks.list"),
      find: unused("bookmarks.find"),
      add: unused("bookmarks.add"),
      remove: unused("bookmarks.remove"),
    },
    ...overrides,
    sessions,
    accounts,
    profiles,
    publicProfiles,
    privatePages,
    pages,
    discoverability,
    cards,
    privateCards,
    images,
    libraryImages,
    privateImages,
    passkeys,
    confirmations,
    notifications,
    chat,
    authorizer,
  } satisfies InternalApiDeps;
}
