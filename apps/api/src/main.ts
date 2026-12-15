// The backend process's composition root: load the configuration (refusing to start on a missing or invalid key),
// build each dependency once, and hand them to the server. Nothing else constructs a dependency.
import { loadServiceIdentity, serviceDid } from "./adapters/atproto/service-identity.ts";
import { type SavedSession, savedSession } from "./adapters/atproto/oauth/oauth-client.ts";
import { GROUP_SCOPE } from "./adapters/atproto/oauth/scopes.ts";
import { boxPublicKey, sealTo } from "@unset-sh/seal";
import { sealedContext } from "./adapters/postgres/sealed-columns.ts";
import { createGrant } from "./adapters/atproto/oauth/grant.ts";
import { createPictureUpload, createWebpUpload } from "./adapters/atproto/pds/blob-upload.ts";
import { createEmailCheck } from "./adapters/atproto/pds/email-check.ts";
import { createCardRepo } from "./adapters/atproto/pds/card-repo.ts";
import {
  createChatKeyCopies,
  createPrivateImages,
  createPrivatePages,
  createForeignSpaceWrites,
  createMemberLists,
  createMemberRecordsCleanup,
  createPrivateRecord,
  createPrivateRecords,
  createPublicRecords,
  createSpaceCardRepo,
  createSpaceFinder,
  newRecordKey,
} from "./adapters/atproto/pds/space-repo.ts";
import { createAccountReports } from "./adapters/atproto/pds/report.ts";
import { createGroupFounding } from "./adapters/atproto/group-host/provision.ts";
import { createGroupDirectory } from "./adapters/atproto/group-host/directory.ts";
import { createGroupMembership } from "./adapters/atproto/group-host/membership.ts";
import { createCommunityTabs } from "./adapters/atproto/group-host/tabs.ts";
import { createActAsGroup } from "./adapters/atproto/group-host/as-group.ts";
import { createTabStore } from "./adapters/atproto/group-host/tab-store.ts";
import { createTabImages } from "./adapters/atproto/group-host/tab-images.ts";
import { createGroupAvatars, MAX_GROUP_AVATAR_BYTES } from "./adapters/atproto/group-host/group-avatar.ts";
import { createJoinForms } from "./adapters/atproto/group-host/join-form.ts";
import { createGroupGrantRevocation } from "./adapters/atproto/group-host/revoke.ts";
import { createGroupGrantStores } from "./adapters/postgres/group-grants.ts";
import { createSpaceReader } from "./adapters/atproto/space-reader.ts";
import { UNNOTIFIED_SWEEP_MS } from "./server/graph-worker.ts";
import { createGraphDue } from "./adapters/postgres/graph-due.ts";
import { createSpaceNotify, watchedSpace } from "./domains/graph/space-notify.ts";
import { createAudiencePages } from "./adapters/atproto/audience-pages.ts";
import { createBookmarks, PLUGIN_BOOKMARKS_PER_HOUR } from "./domains/bookmarks/bookmarks.ts";
import { createGraph, INBOX } from "./domains/graph/graph.ts";
import { notify } from "./domains/notifications/notifications.ts";
import { type CommunityNotices, createCommunityNotices } from "./domains/communities/notices.ts";
import { communitySource, pluginSource } from "./domains/notifications/settings.ts";
import { createNotificationSettingsService } from "./modules/notification-settings/service.ts";
import { memberNotificationSettings } from "./server/notification-settings.ts";
import { pluginNotices } from "./server/plugin-notices.ts";
import {
  createMemberEmail,
  createAuthExport,
  createMemberJoined,
  createMemberUser,
  createStrongSignIn,
} from "./adapters/auth/member-user.ts";
import { createNetworkHistory } from "./adapters/atproto/network-history.ts";
import { createAgentBudget, createLocalAgentBudget } from "./adapters/valkey/agent-budget.ts";
import { createDailyCounts, createLocalDailyCounts } from "./adapters/valkey/daily-counts.ts";
import { createTrustStore } from "./adapters/postgres/trust-store.ts";
import { createTrust } from "./domains/trust/trust.ts";
import { createChatUnlock } from "./adapters/auth/chat-unlock.ts";
import { AUDIENCE_SPACES, publishAudience, withdrawAudience } from "./domains/profile/audience.ts";
import { createPageStore } from "./adapters/atproto/pds/page-store.ts";
import { createProfileStore } from "./adapters/atproto/pds/profile-store.ts";
import { createRecordStore } from "./adapters/atproto/pds/record-store.ts";
import { createPublicImages } from "./adapters/atproto/public-image.ts";
import { createServiceReports } from "./adapters/ozone/service-report.ts";
import { reportedAccount } from "./domains/moderation/report.ts";
import { watchListFile } from "./adapters/text-lists/index.ts";
import { createTextClassifier } from "./adapters/text-classifier/index.ts";
import { EMPTY_LISTS } from "./domains/text-safety/lists.ts";
import { createTextSafety } from "./domains/text-safety/screen.ts";
import { IMAGE_COLLECTION } from "./domains/profile/page-commit.ts";
import { PROFILE_COLLECTION } from "./domains/profile/profile.ts";
import { createStyles, STYLE_COLLECTION, STYLE_KEY } from "./domains/profile/style.ts";
import { MAIN_PAGE } from "./domains/profile/visibility.ts";
import { createPublicProfiles } from "./adapters/atproto/public-profile.ts";
import { createAppviewIndex } from "./adapters/postgres/appview-index.ts";
import { createMembers } from "./adapters/postgres/members.ts";
import {
  createPreferences,
  lockedPreferences,
  PREFERENCES_COLLECTION,
  PREFERENCES_KEY,
} from "./domains/profile/preferences.ts";
import {
  createAccounts,
  createAgents,
  createAuth,
  createAuthDatabase,
  createCodeAttempts,
  createConfirmations,
  createDeletionRequests,
  createPasskeys,
  createSessions,
  createSessionSweep,
  disconnectAllAgents,
  createErasureRetry,
  type MethodChanges,
  createSignUpSweep,
  createUserErasure,
  telemetryVariablesSet,
} from "./adapters/auth/index.ts";
import {
  createChatServer,
  createDoorAskReader,
  createTicketSigner,
  doorKeys,
  ERASE_KID,
  importSigningKey,
} from "./adapters/chat-server/index.ts";
import {
  createChatCount,
  createDoorPasskeys,
  createEndDoorSessions,
  createEraseAtDoor,
} from "./adapters/chat-door/index.ts";
import { drawAvatar } from "./adapters/avatar/draw.ts";
import {
  agentClientMetadata,
  atproto,
  createNetGuard,
  guardedFetch,
  internalPolicy,
  libraryFetch,
  networkHistory,
} from "./adapters/egress/index.ts";
import { createLinkPreview } from "./adapters/link-preview/index.ts";
import { createMediaBucket } from "./adapters/media-bucket/index.ts";
import { createImageConverter } from "./adapters/image-worker/index.ts";
import { ONCE_LINK_S, pictureLink } from "./domains/picture-proxy/link.ts";
import { createOpenFgaAuthz } from "./adapters/openfga/index.ts";
import { createPluginRunner } from "./adapters/plugin-runner/index.ts";
import { createPackageStore, MAX_FILE as MAX_PACKAGE_FILE } from "./adapters/plugin-store/index.ts";
import { createPluginCatalog } from "./adapters/plugin-store/catalog.ts";
import { createPluginData, pluginDataPolicy } from "./adapters/plugin-data/index.ts";
import { createPluginInstallations } from "./adapters/postgres/plugin-installations.ts";
import { createPlugins, MAX_DATA_BYTES, NOTICES_PER_HOUR, PLUGIN_RUN_TIMEOUT_MS } from "./domains/plugins/index.ts";
import { createPluginRuns } from "./adapters/valkey/plugin-runs.ts";
import { createWorkerTokenStore } from "./adapters/valkey/worker-tokens.ts";
import { createWorkerEnvelopeReader, workerKeys } from "./adapters/plugin-worker/envelope.ts";
import { createWorkerSessions } from "./domains/plugins/worker-session.ts";
import { createNoticeLimit } from "./adapters/valkey/plugin-notices.ts";
import { reportOnce } from "./adapters/valkey/report-once.ts";
import { answers, clientOf } from "./adapters/valkey/client.ts";
import { createPluginEvents } from "./adapters/valkey/plugin-events.ts";
import { type MemberEvent, type PluginEvent, raiseFor, schedule } from "./domains/plugins/events.ts";
import { connectionOf } from "./adapters/postgres/config.ts";
import { ping } from "@unset-sh/db";
import { LockNamespace, withAdvisoryLock } from "./adapters/postgres/lock.ts";
import { createLiveSessions } from "./adapters/auth/live-sessions.ts";
import {
  createChatAccountStore,
  createChatHistoryMarks,
  createChatKeyResets,
  createChatSetups,
  createDoorPasskeyFlags,
} from "./adapters/postgres/chat-account-store.ts";
import { createChatJtiStore } from "./adapters/postgres/chat-jti-store.ts";
import { createChatSessionEndStore } from "./adapters/postgres/chat-session-end-store.ts";
import { createDiscoverabilityStore } from "./adapters/postgres/discoverability-store.ts";
import { createMemberRows } from "./adapters/postgres/member-rows.ts";
import { createErasedMembers } from "./adapters/postgres/erased-members.ts";
import { createMemberExport } from "./adapters/postgres/member-export.ts";
import { createNotificationStore } from "./adapters/postgres/notification-store.ts";
import { createPool } from "./adapters/postgres/pool.ts";
import {
  createWebSearch,
  cacheCapabilities,
  createSearchCapabilities,
  createSearchMedia,
  SEARCH_MEDIA_TYPES,
} from "./adapters/searxng/index.ts";
import { createSmtpMailer, parseSmtpUrl } from "./adapters/mail/index.ts";
import { createCheckVerdicts, createDraftStore } from "./adapters/valkey/image-drafts.ts";
import { backendConfig } from "./config.ts";
import { checkedRead } from "./domains/image/served.ts";
import { pictureFiles, rehomeCards } from "./domains/profile/card-visibility.ts";
import { readOwnedDocuments } from "./domains/profile/own-documents.ts";
import { createPageChanges } from "./adapters/postgres/page-changes.ts";
import { eraseMember } from "./domains/account/erasure.ts";
import { exportMember, spacesOf } from "./domains/account/export.ts";
import { createChatAccountLifecycle } from "./domains/chat/lifecycle.ts";
import { createDeleteChatMedia } from "./domains/chat/media.ts";
import { createImageUploads, uploadsAllowed } from "./domains/image/upload.ts";
import { createPictureCheck } from "./server/picture-check.ts";
import { createPageLock } from "./server/page-lock.ts";
import { createPictureScreen, parseHeldList } from "./domains/image/safety.ts";
import { REASON_TYPES } from "./domains/moderation/report.ts";
import { createEvidenceKeeper } from "./domains/image/evidence.ts";
import { createEvidenceStore } from "./adapters/postgres/evidence-store.ts";
import { MAX_FILE_BYTES } from "./domains/image/image.ts";
import { createHandleVerifier, type Did, parseDid, parseHandle, resolveHandle } from "./domains/identity/index.ts";
import { createDiscoverability } from "./domains/profile/discoverability.ts";
import { createProfiles, createProfileVisibility } from "./domains/profile/operations.ts";
import { AGENT_CALLS_PER_HOUR } from "./modules/agents/contracts.ts";
import { agentTools } from "./modules/agents/tools.ts";
import { createChat } from "./modules/chat/service.ts";
import { chatNoticeMail } from "./modules/chat/notices.ts";
import { createChatAccountMaker, createChatBlocks, type Localpart } from "./domains/chat/account.ts";
import { createSessionEnds, endingChatDevices } from "./domains/chat/session-end.ts";
import { createNotifications } from "./modules/notifications/service.ts";
import {
  MAX_PEOPLE,
  MAX_MEDIA_BYTES,
  NO_SEARCH_CAPABILITIES,
  type PeopleSearchPort,
  type SearchCapabilitiesPort,
  type SearchMediaPort,
  type WebSearchPort,
} from "./modules/search/contracts.ts";
import { personOf } from "./domains/profile/people.ts";
import { serve, servePluginCalls } from "./server/serve.ts";
import { createAtprotoRuntime } from "./server/atproto-runtime.ts";
import { startCleanup } from "./server/cleanup.ts";
import { bootOrExit, ConfigError, exitOnConfigError } from "@unset-sh/server-kit";
import { createLogger, warnOf, warnOnFailure } from "./shared/log/index.ts";
import { timedStep } from "./shared/log/steps.ts";

// Better Auth sends telemetry once both of these are set, whatever its config says (better-auth.ts). Checked first, so
// no other key can hide it.
const telemetry = telemetryVariablesSet(process.env);
if (telemetry.length > 0) exitOnConfigError(new ConfigError(telemetry.map((key) => ({ key, reason: "invalid" }))));

const config = bootOrExit(backendConfig);
const log = createLogger({
  service: config.UNSET_SERVICE,
  commit: config.UNSET_COMMIT,
  env: config.UNSET_ENV,
});

const connection = connectionOf(config);
const pool = createPool({
  connection,
  service: "backend",
  max: config.PG_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
const lockPool = createPool({
  connection,
  service: "backend-lock",
  max: config.LOCK_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
// Graph and notification-settings writes may restore OAuth while holding their lock; use a separate bounded pool.
const graphLockPool = createPool({
  connection,
  service: "graph-lock",
  max: 2,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
// Bookmark writes call the PDS, which may take the OAuth lock from lockPool, while holding their member lock.
const bookmarkLockPool = createPool({
  connection,
  service: "bookmark-lock",
  max: 2,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
// unset's grants on communities are revoked while an erasure holds the member's OAuth lock from lockPool.
const groupLockPool = createPool({
  connection,
  service: "group-lock",
  max: 2,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
// A plugin removal takes its pluginData lock from lockPool while holding its install lock.
const pluginInstallLockPool = createPool({
  connection,
  service: "plugin-install-lock",
  max: 2,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
// The erasure lock is taken while a sign-in or the erasure retry holds the account's OAuth lock from lockPool.
const erasureLockPool = createPool({
  connection,
  service: "erasure-lock",
  max: 2,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
// A request-path deletion holds its member lock across the PDS calls, which may take the OAuth lock from lockPool.
const deletionLockPool = createPool({
  connection,
  service: "deletion-lock",
  max: 2,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
});
const authDatabase = createAuthDatabase({
  connection: {
    ...connection,
    username: config.PG_AUTH_USER,
    password: config.PG_AUTH_PASSWORD.reveal(),
  },
  max: config.PG_AUTH_POOL_MAX,
  connectTimeoutS: config.PG_CONNECT_TIMEOUT_S,
  log,
});

const {
  sealer,
  guard,
  plcUrl,
  network,
  resolveDid,
  sessionStore,
  stateStore,
  signInLock,
  client,
  clientFor,
  oauthClientMetadata,
  pdsCall,
  liveGrants,
} = await createAtprotoRuntime(config, pool, lockPool, log, groupLockPool).catch(exitOnConfigError);
const serviceIdentity = await loadServiceIdentity(config.WEB_ORIGIN, config.SERVICE_SIGNING_KEY).catch(
  exitOnConfigError,
);
const publicGuard = createNetGuard({ internalHosts: [], allowLoopback: false, commit: config.UNSET_COMMIT });
const groupGrants = createGroupGrantStores<SavedSession>({ pool, sealer, log });
const groupHostDid = config.GROUP_HOST_URL === undefined ? undefined : serviceDid(config.GROUP_HOST_URL);
const foundCommunity =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
    ? undefined
    : createGroupFounding({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        identity: serviceIdentity,
        client,
        pdsCall,
        scope: GROUP_SCOPE,
        saveGrant: (member, group, session) => groupGrants.forMember(member).set(group, savedSession(session)),
        fetch: libraryFetch(guard, plcUrl),
        log,
      });
const communityDirectory =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
    ? undefined
    : createGroupDirectory({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        identity: serviceIdentity,
        fetch: libraryFetch(guard, plcUrl),
      });
const actAsGroup =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined
    ? undefined
    : createActAsGroup({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        client,
        pdsCall,
        fetch: libraryFetch(guard, plcUrl),
      });
const communityMembership =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined || actAsGroup === undefined
    ? undefined
    : createGroupMembership({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        pdsCall,
        asGroup: actAsGroup,
        fetch: libraryFetch(guard, plcUrl),
      });
const communityTabs =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
    ? undefined
    : createCommunityTabs({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        identity: serviceIdentity,
        pdsCall,
        fetch: libraryFetch(guard, plcUrl),
      });
const communityTabStore =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined || actAsGroup === undefined
    ? undefined
    : createTabStore({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        pdsCall,
        fetch: libraryFetch(guard, plcUrl),
        asGroup: actAsGroup,
      });
const communityJoinForms =
  config.GROUP_HOST_URL === undefined ||
  groupHostDid === undefined ||
  serviceIdentity === undefined ||
  actAsGroup === undefined
    ? undefined
    : createJoinForms({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        identity: serviceIdentity,
        fetch: libraryFetch(guard, plcUrl),
        asGroup: actAsGroup,
      });
const grant = createGrant({
  client,
  dropTokenSet: (did) => sessionStore.del(did),
  scopes: signInLock,
  resolveHandle: async (handle) => {
    const parsed = parseHandle(handle);
    return parsed === null ? { status: "not_found" } : resolveHandle(network, parsed);
  },
  signUpServer: config.SIGN_UP_SERVER,
  log,
});
// Every decision on who may do what goes to OpenFGA, and sign-in records what it decides from.
const {
  authorizer,
  facts,
  plugins: pluginProjection,
} = createOpenFgaAuthz({
  url: config.OPENFGA_URL,
  storeId: config.OPENFGA_STORE_ID,
  modelId: config.OPENFGA_MODEL_ID,
  key: config.OPENFGA_KEY,
  timeoutMs: config.OPENFGA_TIMEOUT_MS,
  log,
});

const erasedMembers = createErasedMembers(pool, { pool: erasureLockPool, log }, signInLock.exclusive);
// Their chat goes through the chat lifecycle (domains/chat/lifecycle.ts), set up with the homeserver below; the caches
// are the handle verifier's and the DID resolver's below.
const eraseUser = createUserErasure(authDatabase, (member, deadline) =>
  eraseMember(
    {
      chatAccounts,
      eraseChat: chatLifecycle?.erase,
      chatUnconfigured: () => log.warn("account.erase_chat_unconfigured", {}),
      ...(plugins === undefined ? {} : { forgetPlugins: (did: Did) => plugins.forget(did) }),
      rows: createMemberRows(pool),
      erased: erasedMembers,
      endGrant: (did, signal) => grant.end(did, signal),
      endGroupGrants: createGroupGrantRevocation({
        grants: groupGrants,
        clientFor,
      }),
      facts,
      forgetCaches: (did) => {
        handles.invalidateHandle(did);
        resolveDid.forget(did);
      },
    },
    member,
    deadline,
  ),
);
const auth = createAuth({
  database: authDatabase,
  secret: config.BETTER_AUTH_SECRET,
  secrets: config.BETTER_AUTH_SECRETS,
  webOrigin: config.WEB_ORIGIN,
  grant,
  facts,
  // A member who deletes their account (domains/account/erasure.ts), and the hourly retry of one that stopped part-way.
  erase: (userId) => eraseUser(userId),
  returned: (did, signedUp) => erasedMembers.returned(did, signedUp),
  // Only where chat is configured (chatAccountMaker below), so a stack without chat keeps no chat rows.
  drawChatAccount: async (did) => chatAccountMaker?.draw(did),
  clientMetadataFetch: guardedFetch(publicGuard, agentClientMetadata, {
    timeoutMs: 5_000,
    maxBytes: 64 * 1024,
    accept: ["application/json"],
  }),
  log,
});

const handles = createHandleVerifier({
  network,
  resolveDid,
  verifyTtlS: config.HANDLE_VERIFY_TTL_S,
  invalidTtlS: config.HANDLE_INVALID_TTL_S,
  cacheMax: config.HANDLE_CACHE_MAX,
  onUnexpected: (error) => log.logError(error),
});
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
  // A chosen avatar is a picture draft (`images`, below), sent to the member's PDS as a card's picture is.
  pictures: {
    draft: (did, id) => images.draft(did, id),
    upload: createWebpUpload(pdsCall),
  },
});
const pages = createProfileVisibility({
  store: createPageStore(pdsCall),
  facts,
  now: () => new Date().toISOString(),
});
// Search and AI: the member's choices in Postgres; a page counts as public for the listing when the member's own repo
// says so, read as a signed-out visitor reads it (the repo, not the authorizer, decides who may read a page).
const discoverability = createDiscoverability({
  store: createDiscoverabilityStore(pool),
  pageVisibility: (did) => publicProfiles.pageVisibility(did),
  handleOf: (did) => handles.verifyHandle(did),
});

// Picture uploads: a check clears the picture, the image worker converts, Valkey keeps the drafts. Worker and Valkey are
// configured together (config.ts); without them, or without a check, uploads answer `uploads_off`
// (domains/image/upload.ts). The check is server/picture-check.ts.
const ozone = config.OZONE_URL === undefined ? undefined : new URL(config.OZONE_URL).origin;
const pictureCheck = createPictureCheck(config, guard);
const valkey =
  config.VALKEY_URL === undefined
    ? undefined
    : {
        url: config.VALKEY_URL,
        timeoutMs: config.VALKEY_TIMEOUT_MS,
        ...(config.VALKEY_PASSWORD ? { password: config.VALKEY_PASSWORD.reveal() } : {}),
        ...(config.VALKEY_TLS_CA ? { ca: config.VALKEY_TLS_CA.reveal() } : {}),
      };
// The queue Valkey, which never evicts: plugin events, run tokens, notice limits, new members' daily counts and
// report-once claims, as the API's own ACL user with its own password.
const queueValkey =
  valkey === undefined || config.VALKEY_QUEUE_URL === undefined
    ? valkey
    : {
        url: config.VALKEY_QUEUE_URL,
        timeoutMs: valkey.timeoutMs,
        username: config.VALKEY_QUEUE_USER,
        ...(config.VALKEY_QUEUE_PASSWORD ? { password: config.VALKEY_QUEUE_PASSWORD.reveal() } : {}),
        ...(valkey.ca === undefined ? {} : { ca: valkey.ca }),
      };
const imageConverter =
  config.IMAGE_WORKER_URL === undefined
    ? undefined
    : createImageConverter({
        origin: config.IMAGE_WORKER_URL,
        timeoutMs: config.IMAGE_WORKER_TIMEOUT_MS,
        ...(config.IMAGE_WORKER_CA && config.INTERNAL_TLS_CERT && config.INTERNAL_TLS_KEY
          ? {
              tls: {
                cert: config.INTERNAL_TLS_CERT.reveal(),
                key: config.INTERNAL_TLS_KEY.reveal(),
                ca: config.IMAGE_WORKER_CA.reveal(),
              },
            }
          : {}),
      });
// The known-abuse screen, last before a draft is kept: the held PDQ list, read once here, and evidence sealed to the
// offline key into the write-only evidence schema. Without both, only test origins take uploads, matched against an
// empty list.
const evidenceStore = createEvidenceStore(pool);
const evidenceKey = config.EVIDENCE_PUBLIC_KEY === undefined ? undefined : boxPublicKey(config.EVIDENCE_PUBLIC_KEY);
// Reports filed in unset's own name (a signed-out visitor's, or an automatic check's): its did:web signs them for our
// Ozone, so both must be configured.
const serviceReports =
  ozone === undefined || config.OZONE_DID === undefined || serviceIdentity === undefined
    ? undefined
    : createServiceReports({
        origin: ozone,
        moderationDid: config.OZONE_DID,
        identity: serviceIdentity,
        fetch: guardedFetch(guard, internalPolicy("ozone-reports", [ozone], 16 * 1024), {
          timeoutMs: 10_000,
          maxBytes: 64 * 1024,
          accept: ["application/json"],
        }),
      });
const heldList =
  config.PICTURE_HASH_LIST === undefined
    ? uploadsAllowed(config.WEB_ORIGIN, config.PICTURE_CHECK === "skip")
      ? parseHeldList("")
      : undefined
    : parseHeldList(await Bun.file(config.PICTURE_HASH_LIST).text());
const pictureScreen =
  heldList === undefined
    ? undefined
    : createPictureScreen({
        list: heldList,
        keep: createEvidenceKeeper({
          seal: (id, bytes) => {
            if (evidenceKey === undefined) throw new Error("no evidence key");
            return sealTo(evidenceKey, bytes, sealedContext("evidence.package.sealed", id));
          },
          store: evidenceStore.keep,
          handleOf: warnOnFailure(log, "evidence.handle_failed", async (did) => {
            const verdict = await handles.verifyHandle(did);
            return verdict.status === "verified" ? verdict.handle : undefined;
          }),
        }),
        flag:
          serviceReports === undefined
            ? undefined
            : (did) =>
                serviceReports({
                  subject: { kind: "account", did },
                  reasonType: REASON_TYPES.childSafetyCsam,
                  comment: "A new picture matched the known-abuse hash list. Its evidence is sealed; it was not kept.",
                  automated: true,
                }),
        events: {
          matched: (kept, flagged) =>
            log.warn("picture.screen_matched", {
              phase: kept ? "evidence_kept" : "evidence_lost",
              kind: flagged ? "flagged" : "not_flagged",
            }),
        },
      });
const images = createImageUploads({
  check: pictureCheck,
  convert: imageConverter,
  screen: pictureScreen,
  drafts: valkey === undefined ? undefined : createDraftStore(valkey),
});

// A picture read from the network passes the upload's check before it is served (domains/image/served.ts).
const publicImages = createPublicImages({
  fetch: libraryFetch(guard, plcUrl),
  // The file's own cap: the lexicon's largest file, over atproto's 1 MiB for everything else.
  fileFetch: guardedFetch(guard, atproto, {
    timeoutMs: 10_000,
    maxBytes: MAX_FILE_BYTES,
  }),
  plcUrl,
  convert: imageConverter,
});
const cachedVerdicts = valkey === undefined ? undefined : createCheckVerdicts(valkey);
// A cache miss or a lost write only means the picture is checked again.
const verdicts =
  cachedVerdicts === undefined
    ? undefined
    : {
        get: warnOnFailure(log, "image.verdict_cache_failed", cachedVerdicts.get),
        set: warnOnFailure(log, "image.verdict_cache_failed", cachedVerdicts.set),
      };
const communityImages =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
    ? undefined
    : createTabImages({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        identity: serviceIdentity,
        pdsCall,
        fetch: libraryFetch(guard, plcUrl),
        fileFetch: guardedFetch(guard, atproto, { timeoutMs: 10_000, maxBytes: MAX_FILE_BYTES }),
      });
const communityAvatars =
  config.GROUP_HOST_URL === undefined || groupHostDid === undefined || serviceIdentity === undefined
    ? undefined
    : createGroupAvatars({
        url: new URL(config.GROUP_HOST_URL),
        did: groupHostDid,
        identity: serviceIdentity,
        fetch: libraryFetch(guard, plcUrl),
        fileFetch: guardedFetch(guard, atproto, { timeoutMs: 10_000, maxBytes: MAX_GROUP_AVATAR_BYTES }),
        convert: imageConverter,
      });

const queueClient = queueValkey === undefined ? undefined : clientOf(queueValkey);
const queueUp = async () =>
  queueValkey === undefined || queueClient === undefined || (await answers(queueClient, queueValkey.timeoutMs));
/**
 * Ready when both pools, OpenFGA and the queue Valkey (when configured) answer; one that is down makes /health 503,
 * never an exception. The cache Valkey stays out: the API serves without it.
 */
const ready = async (): Promise<boolean> => {
  const backendUp = ping(pool).then(
    () => true,
    () => false,
  );
  const [own, auth_, decides, queued] = await Promise.all([
    backendUp,
    authDatabase.ready(),
    authorizer.ready(),
    queueUp(),
  ]);
  return own && auth_ && decides && queued;
};

// config.ts holds all three or none, and none only in dev and test.
const { INTERNAL_TLS_CERT: cert, INTERNAL_TLS_KEY: key, INTERNAL_TLS_CLIENT_CA: clientCa } = config;
const tls =
  cert && key && clientCa ? { cert: cert.reveal(), key: key.reveal(), clientCa: clientCa.reveal() } : undefined;
const stateCleanup = startCleanup({
  sweep: stateStore.sweep,
  log,
  events: {
    done: "oauth.state_sweep_done",
    failed: "oauth.state_sweep_failed",
  },
});
const notificationStore = createNotificationStore(pool);
// The session read also answers whether the member's email is confirmed, asking their PDS when the cached answer is
// stale (domains/identity/email.ts).
const sessions = createSessions(auth, {
  askEmail: createEmailCheck(pdsCall),
  disconnectAgents: (userId) => disconnectAllAgents(authDatabase, userId),
  serializeErasure: (did, work) => erasedMembers.serialize(did, work),
  log,
});
const methodChanges: MethodChanges = (userId, work) =>
  withAdvisoryLock({ pool: lockPool, log }, LockNamespace.confirmationMethods, userId, work);
const passkeys = createPasskeys(auth, methodChanges);
// Confirmation codes by email, when a mail server is configured; the URL is checked here, so a bad one refuses boot.
const mailServer =
  config.MAIL_SMTP_URL === undefined
    ? undefined
    : parseSmtpUrl(config.MAIL_SMTP_URL.reveal().trim(), config.UNSET_ENV === "dev" || config.UNSET_ENV === "test");
if (config.MAIL_SMTP_URL !== undefined && mailServer === null) throw new Error("MAIL_SMTP_URL is not a valid SMTP URL");
const sendMail =
  mailServer == null || config.MAIL_FROM === undefined
    ? undefined
    : createSmtpMailer({
        server: mailServer,
        from: config.MAIL_FROM,
        timeoutMs: 5_000,
      });
const confirmations = createConfirmations(auth, sendMail, createCodeAttempts(authDatabase), methodChanges);
const deletionRequests = createDeletionRequests(auth, {
  announce: async (userId, sessionId) => {
    const sent = await notify(
      { insert: (notification) => notificationStore.insert(userId, notification, undefined) },
      { reason: "account_deletion_requested", requesterSessionId: sessionId },
    );
    if (!sent.ok) throw new Error("notification.account_deletion_requested_refused");
  },
  sendMail,
  alone: (userId, work) =>
    withAdvisoryLock({ pool: deletionLockPool, log }, LockNamespace.deletionRequest, userId, work, {
      waitMs: 30_000,
      holdMs: 90_000,
      keepAlive: true,
    }),
});
const accounts = createAccounts(auth, log);
const notifications = createNotifications(notificationStore, (headers) => sessions.viewer(headers));
// SearXNG is one origin inside the stack; its answer is capped at 5 s and 1 MiB, JSON only.
const searxng = config.SEARXNG_URL === undefined ? undefined : new URL(config.SEARXNG_URL).origin;
const searchWeb: WebSearchPort =
  searxng === undefined
    ? () => Promise.resolve({ ok: false, reason: "unavailable" })
    : createWebSearch({
        origin: searxng,
        fetch: guardedFetch(guard, internalPolicy("searxng", [searxng]), {
          timeoutMs: 5_000,
          maxBytes: 1024 * 1024,
          accept: ["application/json"],
        }),
      });
const searchCapabilities: SearchCapabilitiesPort =
  searxng === undefined
    ? () => Promise.resolve(NO_SEARCH_CAPABILITIES)
    : cacheCapabilities(
        createSearchCapabilities({
          origin: searxng,
          fetch: guardedFetch(guard, internalPolicy("searxng", [searxng]), {
            timeoutMs: 5000,
            maxBytes: 1024 * 1024,
            accept: ["application/json"],
          }),
        }),
        60_000,
      );
const searchMedia: SearchMediaPort =
  searxng === undefined
    ? () => Promise.resolve({ ok: false, reason: "unavailable" })
    : createSearchMedia({
        origin: searxng,
        fetch: guardedFetch(guard, internalPolicy("searxng", [searxng]), {
          timeoutMs: 5000,
          maxBytes: MAX_MEDIA_BYTES,
          accept: SEARCH_MEDIA_TYPES,
        }),
      });
// Search pictures go through the picture proxy (domains/picture-proxy) when it is set up, on links that last a day.
const proxyKey = config.PICTURE_PROXY_KEY;
const pictureLinkKey = proxyKey === undefined ? undefined : new Uint8Array(Buffer.from(proxyKey.reveal()));
const searchPictureLink =
  pictureLinkKey === undefined
    ? undefined
    : (source: string, size: "thumb" | "full") =>
        pictureLink(pictureLinkKey, {
          source,
          size,
          kept: false,
          expires: Math.floor(Date.now() / 1000) + ONCE_LINK_S,
        });
// Chat: the homeserver and both keys are configured together or not at all (config.ts); the count is the door's,
// signed with the ticket key, and without its URL or that key, or past 300 ms (adapters/chat-door), it is null.
const { CHAT_SERVER_URL: chatServerUrl, CHAT_TICKET_SIGNING_KEY: ticketKey, CHAT_DOOR_PUBLIC_KEY: doorKey } = config;
const appview = createAppviewIndex(pool);
const publicProfiles = createPublicProfiles({
  fetch: libraryFetch(guard, plcUrl),
  plcUrl,
  dnsTimeoutMs: config.IDENTITY_DNS_TIMEOUT_MS,
  index: appview,
});
const pageLock = createPageLock({ pool: lockPool, log });
const audienceStores = {
  followers: pageLock.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.followers)),
  friends: pageLock.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.friends)),
  chosen: pageLock.guard(createSpaceCardRepo(pdsCall, AUDIENCE_SPACES.chosen)),
};
const runPageMutation = pageLock.run;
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
  return published && pageLock.held();
};
const libraryImages = {
  // Ozone labels the record that holds a picture: the library image, or the profile that holds the avatar.
  read: checkedRead(
    publicImages.read,
    pictureCheck,
    verdicts,
    (did, rkey) => `at://${did}/${IMAGE_COLLECTION}/${rkey}`,
  ),
  readAvatar: checkedRead(
    publicImages.readAvatar,
    pictureCheck,
    verdicts,
    (did) => `at://${did}/${PROFILE_COLLECTION}/${MAIN_PAGE}`,
  ),
};
const privateImages = createPrivateImages(pdsCall);
const pageCards = {
  public: pageLock.guard(createCardRepo(pdsCall)),
  private: pageLock.guard(createSpaceCardRepo(pdsCall)),
};
const pageChanges = createPageChanges(pool);
/** Has the graph worker move again the cards a level change left in the wrong place. */
const queuePageChange = (did: Did): Promise<void> =>
  pageChanges.enqueue(did).catch(() => log.warn("page.retry_unqueued"));
/** Caller holds the page's lock: moves each card whose place no longer matches the page's level. */
const rehomePage = async (did: Did): Promise<void> => {
  const files = pictureFiles({ public: libraryImages.read, private: privateImages.read });
  const unmoved = await rehomeCards(pageCards, did, new Date().toISOString(), files, readOwnedDocuments);
  if (unmoved > 0) await queuePageChange(did);
};
// Follows, friendships and requests over the members' own spaces; the space host decides who reads what.
const memberUser = createMemberUser(authDatabase);
const memberEmail = createMemberEmail(authDatabase);
const memberLists = createMemberLists(pdsCall);
const spaceFetch = libraryFetch(guard, plcUrl);
const spaceNotify =
  config.SPACE_NOTIFY_KEY === undefined
    ? undefined
    : createSpaceNotify(
        new Uint8Array(Buffer.from(config.SPACE_NOTIFY_KEY.reveal())),
        new URL(config.WEB_ORIGIN).origin,
      );
const graphDue = createGraphDue(pool);
const spaceReader = createSpaceReader({
  pdsCall,
  fetch: (input, init) => timedStep("space-fetch", () => spaceFetch(input, init)),
  plcUrl,
  ...(spaceNotify === undefined
    ? {}
    : {
        notify: spaceNotify.registration,
        unconfirmed: (did, space) => {
          if (watchedSpace(space)?.kind === "inbox")
            void graphDue.later(did, 0, UNNOTIFIED_SWEEP_MS).catch(warnOf(log, "graph.requeue_failed"));
        },
      }),
});
// Which senders' notifications the member wants shown and counted, from their private space; delivery reads the copy.
const notificationSettings = memberNotificationSettings(pdsCall, valkey, { pool: graphLockPool, log }, spaceReader);
const memberPreferences = createPreferences(createPrivateRecord(pdsCall, PREFERENCES_COLLECTION, PREFERENCES_KEY), () =>
  new Date().toISOString(),
);
const graph = createGraph({
  serialize: (did, fn) =>
    withAdvisoryLock({ pool: graphLockPool, log }, LockNamespace.graph, did, fn, { keepAlive: true }),
  own: createPrivateRecords(pdsCall),
  published: createPublicRecords(pdsCall),
  foreign: createForeignSpaceWrites(pdsCall),
  members: memberLists,
  reader: spaceReader,
  isMember: (did) => createMembers(pool).has(did),
  // A pointer in the other member's notification list, named by the actor's verified handle (else their DID).
  tell: async (to, reason, about) => {
    try {
      const userId = await memberUser(to);
      if (userId === null) return;
      const verdict = await handles.verifyHandle(about);
      const topic = verdict.status === "verified" && verdict.handle.length <= 64 ? verdict.handle : about;
      await notify(
        // One entry per reason and account a day, however often they follow, unfollow and follow again.
        {
          insert: async (notification) => {
            const choice = await notificationSettings.choose(to, notification);
            if (!choice.show) return;
            await notificationStore.insertUnder(userId, { ...notification, counted: choice.badge }, 1, 24);
          },
        },
        { reason, topic },
      );
    } catch {
      log.warn("graph.tell_failed", { reason });
    }
  },
  untell: warnOnFailure(log, "graph.untell_failed", async (to, reason, about) => {
    const userId = await memberUser(to);
    if (userId === null) return;
    const verdict = await handles.verifyHandle(about);
    await notificationStore.retract(userId, reason, verdict.status === "verified" ? [verdict.handle, about] : [about]);
  }),
  chat: (me, other, on) => chatBlocks.keep(me, other, on),
  pending: warnOnFailure(log, "graph.pending_failed", graphDue.changed),
  newKey: newRecordKey,
  now: () => new Date().toISOString(),
});
const dailyCounts = queueValkey === undefined ? createLocalDailyCounts() : createDailyCounts(queueValkey);
// New accounts earn trust (domains/trust): the standing in Postgres, today's allowances in the queue Valkey (or this
// process without it), and the ways to lift the limits early, looked at again on each review and never stored.
const trust = createTrust({
  store: createTrustStore(pool),
  joinedAt: createMemberJoined(authDatabase),
  counter: { ...dailyCounts, refund: warnOnFailure(log, "trust.refund_failed", dailyCounts.refund) },
  signals: {
    strongSignIn: createStrongSignIn(authDatabase),
    networkHistory: createNetworkHistory(
      guardedFetch(guard, networkHistory, {
        timeoutMs: 3_000,
        maxBytes: 64 * 1024,
        accept: ["application/json"],
      }),
    ),
    async filledPage(did) {
      const read = await publicProfiles.read(did);
      return (
        read.ok &&
        read.noPage !== true &&
        read.visibility === "public" &&
        Boolean(read.profile.displayName?.trim()) &&
        Boolean(read.profile.description?.trim()) &&
        read.cards.length > 0
      );
    },
    async friends(did) {
      const listed = await memberLists.list(did, "sh.unset.space.friends");
      if (!listed.ok) throw new Error("friends unreadable");
      return listed.value.flatMap((each) => parseDid(each) ?? []);
    },
  },
  now: () => new Date(),
});
const linkPreview = createLinkPreview({
  guard: publicGuard,
  timeoutMs: 8_000,
  pageBytes: 4 * 1024 * 1024,
  pictureBytes: 10 * 1024 * 1024,
});

const searchPeople: PeopleSearchPort = async (words, excluded, page, order) => {
  const rows = await appview.people(words, MAX_PEOPLE + 1, excluded, (page - 1) * MAX_PEOPLE, order);
  return {
    people: rows.slice(0, MAX_PEOPLE).map(personOf),
    more: rows.length > MAX_PEOPLE,
  };
};
const doorCount = config.CHAT_DOOR_COUNT_URL === undefined ? undefined : new URL(config.CHAT_DOOR_COUNT_URL).origin;
const doorFetch =
  doorCount === undefined
    ? undefined
    : guardedFetch(guard, internalPolicy("chat-door", [doorCount]), {
        timeoutMs: 2_000,
        maxBytes: 1024,
        accept: ["application/json"],
      });
const ticketSigner = ticketKey ? createTicketSigner(await importSigningKey(ticketKey)) : undefined;
const chatServerOrigin = chatServerUrl === undefined ? undefined : new URL(chatServerUrl).origin;
// The homeserver's client API, signed in by the API's own server tickets (adapters/chat-server). Deactivating an account
// is signed with the separate erase key (kid `erase`, Synapse's chat_erase_public_key); without it, deactivate is false
// and account deletion stops before anything else for a member with chat (domains/account/erasure.ts).
const eraseSigner = config.CHAT_ERASE_SIGNING_KEY
  ? createTicketSigner(await importSigningKey(config.CHAT_ERASE_SIGNING_KEY), ERASE_KID)
  : undefined;
const chatServerClient =
  chatServerOrigin && ticketSigner
    ? createChatServer({
        origin: chatServerOrigin,
        fetch: guardedFetch(
          guard,
          {
            ...internalPolicy("chat-server", [chatServerOrigin]),
            deletes: true,
          },
          {
            timeoutMs: 5_000,
            maxBytes: 64 * 1024,
            accept: ["application/json"],
          },
        ),
        sign: ticketSigner,
        ...(eraseSigner ? { signErase: eraseSigner } : {}),
      })
    : undefined;
// The ignore list is one account-data value that Matrix replaces whole, with no compare-and-swap: two blocks changed
// at once would each write back the list they read, and one would be lost. Each member's changes take turns, across
// every replica; a lock not taken in time is a failed change, which the caller repeats.
const chatServer =
  chatServerClient === undefined
    ? undefined
    : {
        ...chatServerClient,
        ignore: (localpart: Localpart, others: readonly Localpart[], on: boolean) =>
          withAdvisoryLock({ pool: lockPool, log }, LockNamespace.chatIgnore, localpart, () =>
            chatServerClient.ignore(localpart, others, on),
          ).catch(() => false),
      };
/** How long an ended session waits for a door that is not configured: 30 days. */
const SESSION_END_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How long a member's report of an account stands as their one open report of it. */
const REPORT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const sessionEndStore = createChatSessionEndStore(pool);
// Without the door's URL and the ticket key there is nothing to end the queued sessions on: rows older than
// SESSION_END_KEEP_MS go in the hourly sweep, so a stack without chat keeps no unbounded list of ended sessions, and one
// whose door is only briefly misconfigured still sends what it queued meanwhile.
const sessionEnds =
  doorCount && doorFetch && ticketSigner
    ? createSessionEnds(
        sessionEndStore,
        createEndDoorSessions({
          origin: doorCount,
          fetch: doorFetch,
          sign: ticketSigner,
        }),
      )
    : undefined;
// The chat media bucket with the API's delete-only key; a member's files go from it and from the homeserver together.
const deleteChatMedia =
  chatServer && config.CHAT_MEDIA_URL && config.CHAT_MEDIA_ACCESS_KEY && config.CHAT_MEDIA_SECRET_KEY
    ? createDeleteChatMedia(
        chatServer,
        createMediaBucket({
          endpoint: new URL(config.CHAT_MEDIA_URL).origin,
          accessKeyId: config.CHAT_MEDIA_ACCESS_KEY,
          secretAccessKey: config.CHAT_MEDIA_SECRET_KEY,
          fetch: guardedFetch(
            guard,
            {
              ...internalPolicy("chat-media", [new URL(config.CHAT_MEDIA_URL).origin]),
              deletes: true,
            },
            {
              timeoutMs: 5_000,
              maxBytes: 64 * 1024,
            },
          ),
        }),
      )
    : undefined;
if (chatServer && deleteChatMedia === undefined) log.warn("chat.media_unconfigured", {});
const chatAccounts = createChatAccountStore(pool);
const chatKeyCopies = createChatKeyCopies(pdsCall);
// Without the homeserver no row is drawn at sign-up (drawChatAccount above), and nothing is made.
const chatBlocks = createChatBlocks(chatAccounts, chatServer);
const chatAccountMaker = chatServer ? createChatAccountMaker(chatAccounts, chatServer) : undefined;
// Account deletion's chat side: the homeserver deactivates and erases the Matrix user, and the door deletes the
// browsers, lock keys and passkeys it keeps for them (on its count listener, signed with the ticket key). Without
// either, a member with chat cannot be erased yet and deletion says so.
const chatLifecycle =
  chatServer && doorCount && doorFetch && ticketSigner
    ? createChatAccountLifecycle(
        chatAccounts,
        {
          ...chatServer,
          deleteMedia: deleteChatMedia ?? (() => Promise.resolve("unavailable" as const)),
        },
        createEraseAtDoor({
          origin: doorCount,
          fetch: doorFetch,
          sign: ticketSigner,
        }),
        Bun.sleep,
        {
          forget: (did) => chatKeyCopies.remove(did),
          left: () => log.warn("chat.space_copy_delete_failed"),
        },
      )
    : undefined;
const chat = createChat({
  viewerOf: (headers) => sessions.viewer(headers),
  stepUp: passkeys.stepUp,
  takeChatReset: (headers, state) => passkeys.takeChatReset(headers, state),
  accounts: chatAccounts,
  // The inbox, and the security email when mail is configured. Only an address proven a day before: one a stolen
  // session just added would carry the only warning to the thief.
  tell: async (did, reason, topic, requesterSessionId) => {
    const userId = await memberUser(did);
    if (userId === null) return;
    const notice = {
      reason,
      topic,
      ...(requesterSessionId === undefined ? {} : { requesterSessionId }),
    };
    const told = await notify({ insert: (n) => notificationStore.insert(userId, n, undefined) }, notice);
    if (!told.ok) throw new Error(`notification.${reason}_refused`);
    const dayAgo = new Date(Date.now() - 86_400_000);
    const to = sendMail === undefined ? null : await memberEmail(userId, dayAgo);
    if (sendMail === undefined || to === null) return;
    const sent = await sendMail(chatNoticeMail(to, reason, topic, config.WEB_ORIGIN), AbortSignal.timeout(10_000));
    if (sent !== "sent") log.warn("chat.notice_mail_failed", { reason });
  },
  ...(chatServer && ticketSigner ? { sign: ticketSigner, server: chatServer } : {}),
  ...(deleteChatMedia ? { deleteMedia: deleteChatMedia } : {}),
  friends: async (one, other) => {
    const sides = await Promise.all([graph.side(one, other, "friend"), graph.side(other, one, "friend")]);
    return sides.every((side) => side.ok && side.value === "accepted");
  },
  syncBlocks: warnOnFailure(log, "chat.block_sync_failed", async (did) => {
    const hidden = await graph.hidden(did);
    if (hidden.ok) await chatBlocks.sync(did, hidden.value.blocked);
  }),
  ...(doorKey
    ? {
        doorAsk: {
          read: createDoorAskReader({
            keys: await doorKeys(doorKey),
            burn: createChatJtiStore(pool),
          }),
          liveSessions: createLiveSessions(authDatabase),
        },
        doorPasskeys: createDoorPasskeyFlags(pool),
        ...(config.CHAT_ORIGIN
          ? {
              unsetPasskeys: createChatUnlock(authDatabase, {
                chatOrigin: new URL(config.CHAT_ORIGIN).origin,
                rpId: new URL(config.WEB_ORIGIN).hostname,
              }),
            }
          : {}),
        setups: createChatSetups(pool),
        historyMarks: createChatHistoryMarks(pool),
        keyResets: createChatKeyResets(pool),
        spaceCopies: chatKeyCopies,
        // A list can hold many credential ids, so it gets more room than the count's 1 KiB.
        ...(doorCount && ticketSigner
          ? {
              doorPasskeyList: createDoorPasskeys({
                origin: doorCount,
                sign: ticketSigner,
                fetch: guardedFetch(guard, internalPolicy("chat-door", [doorCount]), {
                  timeoutMs: 2_000,
                  maxBytes: 64 * 1024,
                  accept: ["application/json"],
                }),
              }),
            }
          : {}),
      }
    : {}),
  // A chat partner's name is their public one: the display name, else a handle that verifies.
  name: async (did) => {
    const read = await publicProfiles.read(did);
    if (!read.ok) return null;
    const { displayName } = read.profile;
    const handle = read.profile.handle === "handle.invalid" ? undefined : read.profile.handle;
    const name = displayName ?? handle;
    if (name === undefined) return null;
    return {
      name,
      ...(handle === undefined ? {} : { handle }),
      official: config.OFFICIAL_ACCOUNTS.includes(did),
    };
  },
  count:
    doorCount === undefined || doorFetch === undefined || ticketSigner === undefined
      ? () => Promise.resolve(null)
      : createChatCount({
          origin: doorCount,
          fetch: doorFetch,
          sign: ticketSigner,
        }),
});
// Plugins run in the plugin runner, from packages in RustFS read with the API's read-only key; all of it or none.
const pluginStore =
  config.PLUGIN_STORE_URL && config.PLUGIN_STORE_ACCESS_KEY && config.PLUGIN_STORE_SECRET_KEY
    ? createPackageStore({
        endpoint: new URL(config.PLUGIN_STORE_URL).origin,
        accessKeyId: config.PLUGIN_STORE_ACCESS_KEY,
        secretAccessKey: config.PLUGIN_STORE_SECRET_KEY,
        fetch: guardedFetch(guard, internalPolicy("plugin-store", [new URL(config.PLUGIN_STORE_URL).origin]), {
          timeoutMs: 5_000,
          maxBytes: MAX_PACKAGE_FILE,
        }),
      })
    : undefined;
// Plugins' stored values, in the same RustFS with the API's own key to bucket plugin-data.
const pluginData =
  config.PLUGIN_STORE_URL && config.PLUGIN_DATA_ACCESS_KEY && config.PLUGIN_DATA_SECRET_KEY
    ? createPluginData({
        endpoint: new URL(config.PLUGIN_STORE_URL).origin,
        accessKeyId: config.PLUGIN_DATA_ACCESS_KEY,
        secretAccessKey: config.PLUGIN_DATA_SECRET_KEY,
        fetch: guardedFetch(guard, pluginDataPolicy(config.PLUGIN_STORE_URL), {
          timeoutMs: 5_000,
          maxBytes: 2 * MAX_DATA_BYTES,
        }),
      })
    : undefined;
const reports =
  config.MODERATION_SERVICE_DID === undefined
    ? undefined
    : createAccountReports(pdsCall, config.MODERATION_SERVICE_DID as Did, log);
const onceReports =
  reports === undefined || queueValkey === undefined ? reports : reportOnce(queueValkey, reports, REPORT_WINDOW_MS);
// A report sent holds a new member's limits until a moderator decides (domains/trust); it never fails the report.
const accountReports: typeof onceReports =
  onceReports === undefined
    ? undefined
    : async (did, subject, reason, details) => {
        const sent = await onceReports(did, subject, reason, details);
        if (sent.ok) await trust.hold(reportedAccount(subject)).catch(() => log.warn("trust.hold_failed"));
        return sent;
      };
// The automatic text checks (domains/text-safety): the known-abuse lists from the file the operator places, reread
// every 10 minutes, and the self-hosted classifier, capped at 5 s and 1 MiB an answer. Flags go to Ozone as unset's
// own automatic reports.
const textLists =
  config.TEXT_SAFETY_LISTS === undefined
    ? undefined
    : await watchListFile(config.TEXT_SAFETY_LISTS, log, 600_000).catch(() =>
        exitOnConfigError(new ConfigError([{ key: "TEXT_SAFETY_LISTS", reason: "invalid" }])),
      );
const textClassifierOrigin =
  config.TEXT_CLASSIFIER_URL === undefined ? undefined : new URL(config.TEXT_CLASSIFIER_URL).origin;
/** Community notices whose failures, which the routes pass over, are logged. */
const warnedNotices = (ports: Parameters<typeof createCommunityNotices>[0]): CommunityNotices => {
  const notices = createCommunityNotices(ports);
  return {
    requested: warnOnFailure(log, "community.notice_failed", notices.requested),
    admitted: warnOnFailure(log, "community.notice_failed", notices.admitted),
    left: warnOnFailure(log, "community.notice_failed", notices.left),
  };
};
const communityNotices =
  communityMembership === undefined
    ? undefined
    : warnedNotices({
        holders: async (group, limit, after) =>
          (await groupGrants.holdersOf(group, limit, after)).flatMap((held) => parseDid(held) ?? []),
        admits: async (member, group) => {
          const standing = await communityMembership.standing(member, group);
          return standing.ok && standing.value.admits;
        },
        tell: async (to, reason, group, topic) => {
          try {
            const userId = await memberUser(to);
            if (userId === null) return;
            await notify(
              {
                insert: async (notification) => {
                  const choice = await notificationSettings.choose(to, notification);
                  if (!choice.show) return;
                  await notificationStore.insertUnder(userId, { ...notification, counted: choice.badge }, 1, 24);
                },
              },
              { reason, community: group, ...(topic === undefined ? {} : { topic }) },
            );
          } catch {
            log.warn("communities.tell_failed", { reason });
          }
        },
        forget: async (member, group) => {
          await notificationSettings.forget(member, communitySource(group));
        },
      });
const textScreens = createTextSafety({
  lists: textLists?.current ?? (() => EMPTY_LISTS),
  ...(textClassifierOrigin === undefined
    ? {}
    : {
        classifier: {
          classify: createTextClassifier({
            origin: textClassifierOrigin,
            fetch: guardedFetch(guard, internalPolicy("text-classifier", [textClassifierOrigin]), {
              timeoutMs: 5_000,
              maxBytes: 1024 * 1024,
              accept: ["application/json"],
            }),
          }),
          policy: {
            threshold: config.TEXT_CLASSIFIER_THRESHOLD / 100,
            flag: new Set(config.TEXT_CLASSIFIER_LABELS),
            childSafety: new Set(config.TEXT_CLASSIFIER_CHILD_LABELS),
          },
        },
      }),
  review: serviceReports,
  log,
});
const noticeLimit = queueValkey === undefined ? undefined : createNoticeLimit(queueValkey, NOTICES_PER_HOUR);
const bookmarks = createBookmarks({
  own: createPrivateRecords(pdsCall),
  now: () => new Date().toISOString(),
  // With Valkey a plugin's bookmarks are counted as saved, so removing them does not reset the hour's count.
  ...(queueValkey === undefined
    ? {}
    : { pluginLimit: createNoticeLimit(queueValkey, PLUGIN_BOOKMARKS_PER_HOUR, "plugin-bookmarks") }),
  serialize: (did, work) =>
    withAdvisoryLock({ pool: bookmarkLockPool, log }, LockNamespace.bookmarks, did, work, { keepAlive: true }),
});
const pluginInstallations = createPluginInstallations(pool);
const plugins =
  config.PLUGIN_RUNNER_URL === undefined || pluginStore === undefined
    ? undefined
    : createPlugins({
        catalog: createPluginCatalog(pluginStore, config.PLUGIN_PACKAGES, log),
        log,
        packages: pluginStore,
        store: pluginInstallations,
        projection: pluginProjection,
        runner: createPluginRunner({
          url: config.PLUGIN_RUNNER_URL,
          timeoutMs: PLUGIN_RUN_TIMEOUT_MS,
        }),
        authorizer,
        blockedBy: async (owner, viewer) => {
          const read = await graph.safety(owner, viewer).catch(() => null);
          return read?.ok !== true || read.value.blocked;
        },
        ...(pluginData === undefined ? {} : { data: pluginData }),
        // Read, merge and write of one member's values hold this lock, so API replicas never lose each other's writes.
        serialize: (key, work) => withAdvisoryLock({ pool: lockPool, log }, LockNamespace.pluginData, key, work),
        serializeInstall: (key, work) =>
          withAdvisoryLock({ pool: pluginInstallLockPool, log }, LockNamespace.pluginInstall, key, work, {
            keepAlive: true,
          }),
        // With Valkey, run tokens are shared by every API process whose broker a run's calls may reach.
        ...(queueValkey === undefined ? {} : { runs: createPluginRuns(queueValkey) }),
        onRollbackFailed: () => log.error("plugin.install_rollback_failed"),
        handleOf: async (author) => {
          const did = parseDid(author);
          if (did === null) return null;
          const verdict = await handles.verifyHandle(did);
          return verdict.status === "verified" ? verdict.handle : null;
        },
        core: {
          // The public name, the same any member reads; the broker has already checked the member may read it.
          readProfile: async (_member, did) => {
            const read = await publicProfiles.read(did);
            if (!read.ok) return null;
            const { displayName, handle } = read.profile;
            return {
              did,
              ...(displayName === undefined || displayName === null ? {} : { displayName }),
              ...(handle === "handle.invalid" ? {} : { handle }),
            };
          },
          notify: pluginNotices({
            memberUser,
            store: notificationStore,
            ...(noticeLimit === undefined ? {} : { limit: noticeLimit }),
            choose: notificationSettings.choose,
          }),
          saveBookmark: async (member, plugin, target) => {
            const saved = await bookmarks.saveFor(member, plugin, target);
            if (saved.ok) return saved.value;
            if (saved.failure === "invalid" || saved.failure === "rate_limited") return saved.failure;
            if (saved.failure === "bookmarks_full") return "full";
            throw new Error(`bookmark not saved: ${saved.failure}`);
          },
          listBookmarks: async (member, plugin) => {
            const held = await bookmarks.listFor(member, plugin);
            if (!held.ok) throw new Error(`bookmarks not read: ${held.failure}`);
            return held.value.map(({ key, createdAt, subject, place }) => ({
              key,
              createdAt,
              ...(subject === undefined ? { href: place.href } : { subject: subject.uri }),
            }));
          },
          removeBookmark: async (member, plugin, key) => {
            const removed = await bookmarks.removeFor(member, plugin, key);
            if (removed.ok) return "removed";
            if (removed.failure === "not_found") return "not_found";
            throw new Error(`bookmark not removed: ${removed.failure}`);
          },
          clearBookmarkPlaces: async (member, plugin) => {
            const cleared = await bookmarks.clearPlaces(member, plugin);
            if (!cleared.ok) throw new Error(`bookmark places not removed: ${cleared.failure}`);
          },
        },
      });
// The events about a member that Core raises for their plugins, on the plugin worker's queue. A raise that fails is
// logged and dropped: the member's own action has already succeeded.
const pluginEvents =
  plugins === undefined || queueValkey === undefined ? undefined : createPluginEvents(queueValkey, { log });
const raisePluginEvent = (did: Did, event: MemberEvent, input: object, key: string): void => {
  if (pluginEvents === undefined) return;
  raiseFor({ installations: pluginInstallations, queue: pluginEvents }, did, event, input, key).catch(() =>
    log.warn("plugin.event_raise_failed"),
  );
};

// The plugin worker's routes (modules/plugin-worker): its sessions and the events and runs it asks for.
const workerKeyMap =
  config.PLUGIN_WORKER_PUBLIC_KEY === undefined ? undefined : await workerKeys(config.PLUGIN_WORKER_PUBLIC_KEY);
const pluginWorker =
  plugins === undefined || queueValkey === undefined || pluginEvents === undefined || workerKeyMap === undefined
    ? undefined
    : {
        ...createWorkerSessions({
          read: createWorkerEnvelopeReader({ keys: workerKeyMap }),
          store: createWorkerTokenStore(queueValkey),
        }),
        schedule: () => schedule({ installations: pluginInstallations, queue: pluginEvents }),
        held: (id: string) => pluginEvents.held(id),
        runEvent: ({ did, plugin, event, input }: PluginEvent) => plugins.runEvent(did, plugin, event, input),
      };
// The runner's calls to Core, admitted by run token on their own listener.
const pluginCalls = plugins === undefined ? undefined : servePluginCalls(plugins, config.PLUGIN_CALLS_PORT, log, tls);
const evidenceCleanup = startCleanup({
  // A package waiting over 7 days for a moderator is warned about, never destroyed by age.
  sweep: async () => {
    const destroyed = await evidenceStore.expire();
    const stale = await evidenceStore.stale();
    if (stale > 0) log.warn("evidence.review_stale", { count: stale });
    return destroyed;
  },
  log,
  events: { done: "evidence.sweep_done", failed: "evidence.sweep_failed" },
});
const noteCleanup = startCleanup({
  sweep: (options) => notificationStore.sweep(options),
  log,
  events: {
    done: "notification.sweep_done",
    failed: "notification.sweep_failed",
  },
});
// Each grant it ends is a revoke call to the member's PDS, so a run may take longer than a single statement.
const sessionSweep = createSessionSweep(authDatabase, grant, liveGrants, log);
const erasureRetry = startCleanup({
  sweep: createErasureRetry({ database: authDatabase, eraseUser, erased: erasedMembers, log }),
  log,
  events: { done: "account.erasure_retried", failed: "account.erasure_retry_failed" },
  timeoutMs: 60_000,
});
// Sign-ups that never agreed to the terms and have not signed in for 30 days are queued for the erasure retry.
const signUpCleanup = startCleanup({
  sweep: createSignUpSweep({ database: authDatabase, erased: erasedMembers }),
  log,
  events: { done: "account.signup_abandoned", failed: "account.signup_sweep_failed" },
  timeoutMs: 60_000,
});
const sessionCleanup = startCleanup({
  // The chat devices of ended sessions are part of what a session leaves behind: the sweep sends the queued ones too.
  sweep: async (options) => {
    // The chat accounts drawn at sign-up whose Matrix user is not made yet are retried here too.
    const [swept, ended, made] = await Promise.all([
      sessionSweep(options),
      sessionEnds?.sweep(options) ?? sessionEndStore.forgetBefore(new Date(Date.now() - SESSION_END_KEEP_MS)),
      chatAccountMaker?.sweep(options) ?? 0,
    ]);
    return swept + ended + made;
  },
  log,
  events: { done: "session.sweep_done", failed: "session.sweep_failed" },
  timeoutMs: 60_000,
});
serve(
  {
    ready,
    ...(spaceNotify === undefined ? {} : { spaceNotify }),
    graphChanged: graphDue.changed,
    settingsChanged: (did) => notificationSettings.changedElsewhere(did),
    oauthClientMetadata: () => oauthClientMetadata,
    serviceDidDocument: () => serviceIdentity?.document(),
    signInServer: async (did) => (await sessionStore.get(did))?.tokenSet.iss ?? null,
    sessions: {
      ...sessions,
      ...(sessionEnds ? endingChatDevices(sessions, sessionEnds) : {}),
      async complete(query, nonce, userAgent, address) {
        const result = await sessions.complete(query, nonce, userAgent, address);
        if (!result.ok) return result;
        try {
          const viewer = await sessions.viewer(new Headers({ authorization: `Bearer ${result.sessionToken}` }));
          if (viewer === null) log.warn("notification.sign_in_failed", { reason: "session" });
          else {
            // Not awaited: the homeserver never slows a sign-in; a failed try is the sweep's.
            void chatAccountMaker?.now(viewer.did);
            // The member's inbox, so a follow or friend request reaches them from their first sign-in; not awaited,
            // and the next sign-in or their first visit to Notifications makes it if this fails.
            void memberLists.ensure(viewer.did, INBOX).catch(warnOf(log, "sign_in.inbox_failed"));
            // The authorizer's tuples reconciled with the page record, so a level that failed to land or one another
            // app wrote reaches them, and the cards moved to match it; then a page for an audience made before pages
            // were copied to its space gets copied. Not awaited.
            void runPageMutation(viewer.did, async () => {
              await pages.sync(viewer.did);
              await rehomePage(viewer.did);
              return publishAudiences(viewer.did);
            }).catch(warnOf(log, "sign_in.page_sync_failed"));
            void plugins?.sync(viewer.did).catch(warnOf(log, "sign_in.plugin_sync_failed"));
            await notifications.recordSignIn(viewer, userAgent);
          }
        } catch {
          // The sign-in already succeeded. The next one can send the alert; this line carries no identifier.
          log.warn("notification.sign_in_failed", { reason: "database" });
        }
        return result;
      },
    },
    passkeys,
    confirmations,
    accounts,
    clearRecords: createMemberRecordsCleanup(pdsCall),
    deletionRequests,
    exportOf: (did, headers) =>
      exportMember(
        {
          sessions: (asked) => sessions.list(asked),
          userOf: memberUser,
          auth: createAuthExport(authDatabase),
          app: createMemberExport(pool),
          plugins: async (member) => (plugins === undefined ? [] : plugins.held(member)),
          spaces: (member) => spacesOf(createSpaceFinder(pdsCall), spaceReader.list, member),
          chatServer: warnOnFailure(log, "export.chat_server_failed", async (member: Did) => {
            const account = await chatAccounts.find(member);
            if (chatServer === undefined || account === null || account.state !== "ready") return null;
            return (await chatServer.held(account.localpart)) ?? undefined;
          }),
        },
        did,
        headers,
      ),
    profiles: {
      ...profiles,
      edit: async (...args) => {
        if (!pageLock.held()) return { ok: false, reason: "pds_unreachable" };
        const edited = await profiles.edit(...args);
        if (edited.ok) {
          const at = new Date().toISOString();
          raisePluginEvent(args[0], "sh.unset.plugin.event.profileChanged", { at }, at);
        }
        return edited;
      },
    },
    publicProfiles,
    agents: createAgents({
      auth,
      database: authDatabase,
      webOrigin: config.WEB_ORIGIN,
      tools: agentTools({ publicProfiles }),
      budget:
        queueValkey === undefined
          ? createLocalAgentBudget(AGENT_CALLS_PER_HOUR)
          : createAgentBudget(queueValkey, AGENT_CALLS_PER_HOUR),
      log,
    }),
    members: createMembers(pool),
    graph,
    bookmarks,
    audiencePages: createAudiencePages(spaceReader),
    audiences: {
      publish: publishAudiences,
      withdraw: async (did) => {
        const withdrawn = await withdrawAudience(did, audienceStores);
        return withdrawn && pageLock.held();
      },
      run: runPageMutation,
    },
    notificationSettings: createNotificationSettingsService(
      notificationSettings,
      async (did) =>
        plugins === undefined
          ? []
          : (await plugins.list(did))
              .filter(
                (plugin) =>
                  plugin.installation?.enabled === true &&
                  plugin.installation.operations.includes("sh.unset.plugin.notify"),
              )
              .map((plugin) => ({ name: plugin.manifest.name, title: plugin.manifest.title })),
      async (did) => {
        if (communityMembership === undefined) return [];
        const listed = await communityMembership.communitiesOf(did);
        return listed.ok ? listed.value : null;
      },
    ),
    preferences: lockedPreferences(
      memberPreferences,
      (did, fn) => withAdvisoryLock({ pool: graphLockPool, log }, LockNamespace.graph, did, fn),
      graph.publish,
    ),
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
      sync: (did) => (!pageLock.held() ? Promise.resolve(false) : pages.sync(did)),
      set: (did, visibility) =>
        !pageLock.held() ? Promise.resolve({ ok: false, reason: "pds_unreachable" }) : pages.set(did, visibility),
    },
    discoverability,
    cards: pageCards.public,
    privateCards: pageCards.private,
    textScreens,
    images,
    libraryImages,
    ...(communityAvatars === undefined
      ? {}
      : {
          communityAvatars: checkedRead(
            communityAvatars,
            pictureCheck,
            verdicts,
            (group) => `at://${group}/org.atgrp.about/self`,
          ),
        }),
    ...(communityImages === undefined
      ? {}
      : {
          communityImages: checkedRead(
            communityImages,
            pictureCheck,
            verdicts,
            (group, rkey) => `at://${group}/${IMAGE_COLLECTION}/${rkey}`,
          ),
        }),
    notifications,
    searchWeb,
    searchCapabilities,
    searchMedia,
    searchPeople,
    linkPreview,
    ...(searchPictureLink === undefined ? {} : { pictureLink: searchPictureLink }),
    report: accountReports,
    serviceReports,
    recordVersion: (did, collection, rkey) => publicProfiles.recordVersion(did, collection, rkey),
    found: foundCommunity,
    communities: communityDirectory,
    listedCommunities: (limit) => groupGrants.newest(limit),
    membership: communityMembership,
    tabs: communityTabs,
    tabStore: communityTabStore,
    joinForms: communityJoinForms,
    ...(communityNotices === undefined ? {} : { notices: communityNotices }),
    official: (did: Did) => config.OFFICIAL_ACCOUNTS.includes(did),
    officialAccounts: config.OFFICIAL_ACCOUNTS,
    chat,
    // Removing a plugin also drops its notification settings entry; a failure leaves an entry nothing reads.
    plugins:
      plugins === undefined
        ? undefined
        : {
            ...plugins,
            async remove(did: Did, name: string) {
              const removed = await plugins.remove(did, name);
              if (removed === "removed") {
                const forgot = await notificationSettings.forget(did, pluginSource(name)).catch(() => null);
                if (forgot?.ok !== true) log.warn("notification.settings_forget_failed");
              }
              return removed;
            },
          },
    pluginWorker,
    trust,
    trustStatus: trust,
    authorizer,
    webOrigin: config.WEB_ORIGIN,
  },
  log,
  { api: config.LISTEN_PORT, probe: config.PROBE_PORT },
  tls,
  async () => {
    await Promise.all([
      stateCleanup.stop(),
      evidenceCleanup.stop(),
      noteCleanup.stop(),
      sessionCleanup.stop(),
      erasureRetry.stop(),
      signUpCleanup.stop(),
      pluginCalls?.stop(),
    ]);
  },
);
