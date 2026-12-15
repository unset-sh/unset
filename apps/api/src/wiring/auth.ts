// Accounts and sign-in: Better Auth over its own database role, the member's AT Protocol grant, passkeys and
// confirmations, account deletion and export, agents, and what a sign-in sets going for the member.
import { isDevOrTest } from "@unset-sh/server-kit";
import { createGroupGrantRevocation } from "../adapters/atproto/group-host/revoke.ts";
import { createGrant } from "../adapters/atproto/oauth/grant.ts";
import { createEmailCheck } from "../adapters/atproto/pds/email-check.ts";
import { createMemberRecordsCleanup, createSpaceFinder } from "../adapters/atproto/pds/space-repo.ts";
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
} from "../adapters/auth/index.ts";
import { createAuthExport } from "../adapters/auth/member-user.ts";
import { agentClientMetadata, guardedFetch } from "../adapters/egress/index.ts";
import { createSmtpMailer, parseSmtpUrl } from "../adapters/mail/index.ts";
import { createErasedMembers } from "../adapters/postgres/erased-members.ts";
import { LockNamespace, withAdvisoryLock } from "../adapters/postgres/lock.ts";
import { createMemberExport } from "../adapters/postgres/member-export.ts";
import { createMemberRows } from "../adapters/postgres/member-rows.ts";
import { createAgentBudget, createLocalAgentBudget } from "../adapters/valkey/agent-budget.ts";
import { eraseMember } from "../domains/account/erasure.ts";
import { exportMember, spacesOf } from "../domains/account/export.ts";
import { endingChatDevices } from "../domains/chat/session-end.ts";
import { INBOX } from "../domains/graph/graph.ts";
import { type Did, parseHandle, resolveHandle } from "../domains/identity/index.ts";
import { notify } from "../domains/notifications/notifications.ts";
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
  { pages, runPageMutation, rehomePage, publishAudiences }: PageWiring,
  { plugins }: PluginWiring,
) {
  const {
    config,
    log,
    pool,
    lockPool,
    erasureLockPool,
    deletionLockPool,
    authDatabase,
    pdsCall,
    facts,
    handles,
    memberUser,
  } = stores;
  const { client, clientFor, network, resolveDid, sessionStore, signInLock, groupGrants, publicGuard } = stores;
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
  const erasedMembers = createErasedMembers(pool, { pool: erasureLockPool, log }, signInLock.exclusive);
  // A member who deletes their account (domains/account/erasure.ts), and the hourly retry of one that stopped
  // part-way. Their chat goes through the chat lifecycle; the caches are the handle verifier's and the DID resolver's.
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
    erase: (userId) => eraseUser(userId),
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
      : parseSmtpUrl(config.MAIL_SMTP_URL.reveal().trim(), isDevOrTest(config));
  if (config.MAIL_SMTP_URL !== undefined && mailServer === null)
    throw new Error("MAIL_SMTP_URL is not a valid SMTP URL");
  const sendMail =
    mailServer == null || config.MAIL_FROM === undefined
      ? undefined
      : createSmtpMailer({
          server: mailServer,
          from: config.MAIL_FROM,
          timeoutMs: 5_000,
        });
  const notificationStore = stores.notificationStore;
  const notifications = createNotifications(notificationStore, (headers) => sessions.viewer(headers));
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
      signInServer: async (did: Did) => (await sessionStore.get(did))?.tokenSet.iss ?? null,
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
      confirmations: createConfirmations(auth, sendMail, createCodeAttempts(authDatabase), methodChanges),
      accounts: createAccounts(auth, log),
      clearRecords: createMemberRecordsCleanup(pdsCall),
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
