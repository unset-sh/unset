// Accounts and sign-in: Better Auth over its own database role, the member's AT Protocol grant, passkeys and
// confirmations, account deletion and export, agents, and what a sign-in sets going for the member.
import { isDevOrTest } from "@unset-sh/server-kit";
import { createGroupGrantRevocation } from "../libs/atproto/group-host/revoke.ts";
import { createGrant } from "../libs/atproto/oauth/grant.ts";
import { createEmailCheck } from "../libs/atproto/pds/email-check.ts";
import { underLease } from "../libs/atproto/pds/pds-call.ts";
import { createMemberRecordsCleanup, createSpaceFinder } from "../libs/atproto/pds/space-repo.ts";
import {
  createAccounts,
  createAgents,
  createAuth,
  createCodeAttempts,
  createConfirmations,
  createDeletionRequests,
  createPasskeys,
  createSessions,
  disconnectAllAgents,
  type MethodChanges,
  createUserErasure,
} from "../libs/auth/index.ts";
import { createAuthExport } from "../libs/auth/member-user.ts";
import { agentClientMetadata, guardedFetch } from "../libs/egress/index.ts";
import { createMail } from "../libs/mail/create.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createMemberExport } from "../libs/postgres/member-export.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { createAgentBudget, createLocalAgentBudget } from "../libs/valkey/agent-budget.ts";
import { eraseMember } from "../modules/account/erasure.ts";
import { exportMember, spacesOf } from "../modules/account/export.ts";
import { endingChatDevices } from "../domains/chat/session-end.ts";
import { INBOX } from "../modules/graph/graph.ts";
import { StoreError } from "../shared/store-error.ts";
import type { Did } from "../shared/identity/index.ts";
import { notify } from "../shared/notifications.ts";
import { AGENT_CALLS_PER_HOUR } from "../modules/agents/contracts.ts";
import { agentTools } from "../modules/agents/tools.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { warnOf, warnOnFailure } from "../shared/log/index.ts";
import type { ChatAccounts } from "./chat-accounts.ts";
import type { GraphWiring } from "./graph.ts";
import type { PageWiring } from "./pages.ts";
import type { PluginWiring } from "./plugins.ts";
import type { Stores } from "./stores.ts";

export function wireAuth(
  stores: Stores,
  { chatAccounts, chatAccountMaker, chatLifecycle, chatServer, sessionEnds }: ChatAccounts,
  { memberLists, spaceReader }: GraphWiring,
  { runPageMutation, settlePage, publishAudiences }: PageWiring,
  { plugins }: PluginWiring,
) {
  const {
    config,
    log,
    pool,
    erasureLockPool,
    deletionLockPool,
    confirmationLockPool,
    authDatabase,
    pdsCall,
    facts,
    identity,
    memberUser,
  } = stores;
  const { clientFor, sessionStore, signInParts, signInLock, groupGrants, publicGuard } = stores;
  const grant = createGrant({
    ...signInParts,
    resolveHandle: identity.resolve,
    signUpServer: config.SIGN_UP_SERVER,
  });
  const erasedMembers = createErasedMembers(pool, { pool: erasureLockPool, log }, signInLock.exclusive);
  // A member who deletes their account (modules/account/erasure.ts), and the hourly retry of one that stopped
  // part-way. Their chat goes through the chat lifecycle; the cache is the identity resolver's.
  const eraseUser = createUserErasure(authDatabase, (member, deadline) =>
    eraseMember(
      {
        chatAccounts,
        eraseChat: chatLifecycle?.erase,
        chatUnconfigured: () => log.warn("account.erase_chat_unconfigured", {}),
        ...(plugins === undefined ? {} : { forgetPlugins: (did: Did) => plugins.forget(did) }),
        rows: createMemberRows(pool),
        erased: erasedMembers,
        stillAlone: signInLock.stillHeld,
        endGrant: (did, signal) => grant.end(did, signal),
        endGroupGrants: createGroupGrantRevocation({
          grants: groupGrants,
          clientFor,
        }),
        facts,
        forgetCaches: identity.forget,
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
    erase: (userId) => eraseUser(userId, signInLock.lost()),
    returned: (did, signedUp) => erasedMembers.returned(did, signedUp),
    // Only where chat is configured, so a stack without chat keeps no chat rows.
    drawChatAccount: async (did) => chatAccountMaker?.draw(did),
    clientMetadataFetch: guardedFetch(publicGuard, agentClientMetadata, {
      timeoutMs: 5_000,
      maxBytes: 64 * 1024,
      accept: ["application/json"],
    }),
    log,
  });
  // The session read also answers whether the member's email is confirmed, asking their PDS when the cached answer is
  // stale (shared/identity/email.ts).
  const sessions = createSessions(auth, {
    askEmail: createEmailCheck(pdsCall),
    disconnectAgents: (userId) => disconnectAllAgents(authDatabase, userId),
    serializeErasure: (did, work) => erasedMembers.serialize(did, work),
    log,
  });
  const methodChanges: MethodChanges = (userId, work) =>
    withAdvisoryLock({ pool: confirmationLockPool, log }, LockNamespace.confirmationMethods, userId, work);
  const passkeys = createPasskeys(auth, methodChanges);
  // Confirmation codes by email, when a mail server is configured; a bad URL refuses boot.
  const sendMail = createMail(config, isDevOrTest(config));
  const notificationStore = stores.notificationStore;
  const notifications = createNotifications(
    notificationStore,
    (headers) => sessions.viewer(headers),
    identity.handleOf,
  );
  return {
    grant,
    erasedMembers,
    eraseUser,
    sessions,
    passkeys,
    sendMail,
    routes: {
      oauthClientMetadata: () => stores.oauthClientMetadata,
      serviceDidDocument: () => stores.serviceIdentity?.document(),
      signInServer: async (did: Did) => {
        const grant = await sessionStore.get(did).catch((error: unknown) => {
          // Not read any more, and the member signs in again: no grant, as far as this answer goes.
          if (error instanceof StoreError && error.code === "store.old_format") return undefined;
          throw error;
        });
        return grant?.tokenSet.iss ?? null;
      },
      sessions: {
        ...sessions,
        ...(sessionEnds ? endingChatDevices(sessions, sessionEnds) : {}),
        async complete(...args: Parameters<typeof sessions.complete>) {
          const [, , userAgent] = args;
          const result = await sessions.complete(...args);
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
              // An account held as inactive may be active again without an event that says so; its PDS is asked.
              void stores.accountChecks.request(viewer.did).catch(warnOf(log, "sign_in.account_check_failed"));
              // The level the page is held to reconciled with its record, so one that failed to land or that another
              // app wrote takes effect, and the cards moved to match it; then a page for an audience made before pages
              // were copied to its space gets copied. Not awaited.
              void runPageMutation(viewer.did, async () => {
                await settlePage(viewer.did);
                return publishAudiences(viewer.did);
              }).catch(warnOf(log, "sign_in.page_sync_failed"));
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
      confirmations: createConfirmations(auth, sendMail, createCodeAttempts(authDatabase), methodChanges),
      accounts: createAccounts(auth, log, signInLock.exclusive),
      clearRecords: createMemberRecordsCleanup(underLease(pdsCall, signInLock)),
      deletionRequests: createDeletionRequests(auth, {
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
      }),
      exportOf: (did: Did, headers: Headers) =>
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
      agents: createAgents({
        auth,
        database: authDatabase,
        webOrigin: config.WEB_ORIGIN,
        tools: agentTools({ publicProfiles: stores.publicProfiles }),
        budget:
          stores.queueValkey === undefined
            ? createLocalAgentBudget(AGENT_CALLS_PER_HOUR)
            : createAgentBudget(stores.queueValkey, AGENT_CALLS_PER_HOUR),
        log,
      }),
      members: stores.members,
      notifications,
    },
  };
}

export type AuthWiring = ReturnType<typeof wireAuth>;
