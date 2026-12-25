// Accounts and sign-in: Better Auth over its own database role, the member's AT Protocol grant, passkeys and
// confirmations, account deletion and export, agents, and what a sign-in sets going for the member.
import { isDevOrTest } from "@unset-sh/server-kit";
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
  createFactorNotices,
  createPasskeys,
  createSessions,
  disconnectAllAgents,
  type FactorChanges,
  createSessionsEnd,
  createUserErasure,
} from "../libs/auth/index.ts";
import { createAuthExport } from "../libs/auth/member-user.ts";
import { agentClientMetadata, guardedFetch } from "../libs/egress/index.ts";
import { createMail } from "../libs/mail/index.ts";
import { createErasedMembers } from "../libs/postgres/erased-members.ts";
import { createInactiveAccounts } from "../libs/postgres/inactive-accounts.ts";
import { LockNamespace, withAdvisoryLock } from "../libs/postgres/lock.ts";
import { createMemberExport } from "../libs/postgres/member-export.ts";
import { createMemberRows } from "../libs/postgres/member-rows.ts";
import { withLease } from "../libs/postgres/work-lease.ts";
import { createAgentBudget, createLocalAgentBudget } from "../libs/valkey/agent-budget.ts";
import { eraseMember } from "../modules/account/erasure.ts";
import { exportMember, spacesOf, pluginSpacesOf } from "../modules/account/export.ts";
import { StoreError } from "../shared/store-error.ts";
import type { SessionSummary } from "../modules/session/contracts.ts";
import type { Did } from "../shared/identity/index.ts";
import { notify } from "../shared/notifications.ts";
import { AGENT_CALLS_PER_HOUR } from "../modules/agents/contracts.ts";
import { agentTools } from "../modules/agents/tools.ts";
import { createNotifications } from "../modules/notifications/service.ts";
import { warnOnFailure } from "../shared/log/index.ts";
import type { ChatAccounts } from "./chat-accounts.ts";
import type { GraphWiring } from "./graph.ts";
import type { JobsWiring } from "./jobs.ts";
import type { PageWiring } from "./pages.ts";
import type { PluginWiring } from "./plugins.ts";
import { createSignInFollowUps, routeSessions } from "./sign-in-follow-ups.ts";
import type { Stores } from "./stores.ts";

export function wireAuth(
  stores: Stores,
  { chatAccounts, chatAccountMaker, chatLifecycle, chatServer, sessionEnds }: ChatAccounts,
  { memberLists, spaceReader, notificationSettings }: GraphWiring,
  { runPageMutation, settlePage, publishAudiences }: PageWiring,
  { storedValues, spaceValues }: PluginWiring,
  jobs: JobsWiring,
) {
  const { config, log, pool, lockPool, ownStoreLockPool, authDatabase, pdsCall, facts, identity, memberUser } = stores;
  const { sessionStore, signInParts, signInLock, groupGrantEnds, publicGuard } = stores;
  const grant = createGrant({
    ...signInParts,
    resolveHandle: identity.resolve,
    signUpServer: config.SIGN_UP_SERVER,
  });
  const erasedMembers = createErasedMembers(pool, { pool: lockPool, log }, signInLock.exclusive);
  // A member who deletes their account (modules/account/erasure.ts), and the hourly retry of one that stopped
  // part-way. Their chat goes through the chat lifecycle; the cache is the identity resolver's.
  const eraseUser = createUserErasure(authDatabase, (member, deadline) =>
    eraseMember(
      {
        chatAccounts,
        eraseChat: chatLifecycle?.erase,
        chatUnconfigured: () => log.warn("account.erase_chat_unconfigured", {}),
        forgetPlugins: (did, still) => storedValues.forget(did, still),
        rows: createMemberRows(pool),
        erased: erasedMembers,
        stillAlone: signInLock.stillHeld,
        endSessions: createSessionsEnd(authDatabase),
        endGrant: (did, signal) => grant.end(did, signal),
        endGroupGrants: (did, erasure) => groupGrantEnds.retire(did, erasure),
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
    deleting: (did) => erasedMembers.deleting(did),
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
  // Confirmation codes by email, when a mail server is configured; a bad URL refuses boot.
  const sendMail = createMail(config, isDevOrTest(config));
  const notificationStore = stores.notificationStore;
  const factorChanges: FactorChanges = {
    alone: (userId, work) =>
      withAdvisoryLock({ pool: ownStoreLockPool, log }, LockNamespace.confirmationMethods, userId, work),
    tell: createFactorNotices({
      insert: (userId, notification) => notificationStore.insert(userId, notification, undefined),
      sendMail,
      webOrigin: config.WEB_ORIGIN,
      log,
    }),
  };
  const passkeys = createPasskeys(auth, factorChanges);
  const notifications = createNotifications(
    notificationStore,
    (headers) => sessions.viewer(headers),
    identity.handleOf,
    notificationSettings.known,
    (did) => stores.publicProfiles.displayName(did),
    () => log.warn("notification.names_unread"),
  );
  const followUps = createSignInFollowUps({
    log,
    chatAccount: chatAccountMaker === undefined ? undefined : (did) => chatAccountMaker.now(did),
    memberLists,
    active: createInactiveAccounts(stores.pool).active,
    accountChecks: stores.accountChecks,
    page: { runPageMutation, settlePage, publishAudiences },
    recordSignIn: (viewer, userAgent) => notifications.recordSignIn(viewer, userAgent),
  });
  const deletionRequests = createDeletionRequests(auth, {
    announce: async (userId, sessionId) => {
      const sent = await notify(
        { insert: (notification) => notificationStore.insert(userId, notification, undefined) },
        { reason: "account_deletion_requested", requesterSessionId: sessionId },
      );
      if (!sent.ok) throw new Error("notification.account_deletion_requested_refused");
    },
    sendMail,
    mailFailed: (warning, result) => log.warn("account.deletion_mail_failed", { kind: warning, reason: result }),
    // One the queue does not take is not sent again; that it failed is logged by now.
    // ast-grep-ignore: no-silent-catch
    warningOwed: (warning) => void warnings?.enqueue(warning).catch(() => undefined),
    // A lease, as the whole deletion runs inside and waits for the member's server. Its own statements on the request
    // refuse what comes late, and the sign-in's lock inside it keeps the account to one deletion.
    alone: (userId, work) =>
      withLease(
        { pool: lockPool, log },
        LockNamespace.deletionRequest,
        userId,
        ({ signal }) => work(signal),
        // Outlasts what the sign-in's turn inside it may take, and its wait for it.
        { waitMs: 30_000, totalMs: 6 * 60_000 },
      ),
    aloneWithWays: factorChanges.alone,
    leaving: (did) => erasedMembers.leaving(did),
  });
  const warnings = jobs?.start({
    name: "deletion-warning",
    timeoutMs: 20_000,
    // Some four hours, of the three days the member has to answer the warning.
    attempts: 15,
    run: async (warning, signal) => {
      if ((await deletionRequests.warnAgain(warning, signal)) === "failed")
        throw new Error("deletion_warning.not_sent");
    },
  });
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
      sessions: routeSessions(sessions, followUps, sessionEnds, log),
      passkeys,
      confirmations: createConfirmations(auth, sendMail, createCodeAttempts(authDatabase), factorChanges),
      accounts: createAccounts(auth, log, signInLock.exclusive),
      clearRecords: createMemberRecordsCleanup(underLease(pdsCall, signInLock)),
      deletionRequests,
      exportOf: (did: Did, headers: Headers, signedIn: readonly SessionSummary[], leaving: AbortSignal) =>
        exportMember(
          {
            sessions: (asked) => sessions.list(asked),
            userOf: memberUser,
            auth: createAuthExport(authDatabase),
            app: createMemberExport(pool),
            plugins: (member) => storedValues.held(member),
            spaces: async (member) =>
              (
                await Promise.all([
                  spacesOf(createSpaceFinder(pdsCall), spaceReader.visit().list, member, leaving),
                  spaceValues === undefined ? [] : pluginSpacesOf((did) => spaceValues.kept(did), member),
                ])
              ).flat(),
            chatServer: warnOnFailure(log, "export.chat_server_failed", async (member: Did) => {
              const account = await chatAccounts.find(member);
              if (chatServer === undefined || account === null || account.state !== "ready") return null;
              return (await chatServer.held(account.localpart)) ?? undefined;
            }),
          },
          did,
          headers,
          signedIn,
        ),
      agents: createAgents({
        auth,
        database: authDatabase,
        webOrigin: config.WEB_ORIGIN,
        tools: agentTools({ publicProfiles: stores.publicProfiles }),
        active: createInactiveAccounts(stores.pool).active,
        budget:
          stores.queueValkey === undefined
            ? createLocalAgentBudget(AGENT_CALLS_PER_HOUR)
            : createAgentBudget(stores.queueValkey, AGENT_CALLS_PER_HOUR),
        log,
      }),
      pictureServers: stores.pictureServers,
      notifications,
    },
  };
}

export type AuthWiring = ReturnType<typeof wireAuth>;
