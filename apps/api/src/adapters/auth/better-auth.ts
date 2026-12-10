// Better Auth behind the Unset session: the bearer plugin, the `atproto` plugin and the passkey plugin. Its HTTP
// handler is not mounted; the internal API calls `auth.api.*` from its own routes, so no Better Auth route is
// reachable. Web keeps the session token in its own cookie and sends it as `Authorization: Bearer`.
// Options that have a default are set anyway, so an upgrade or an environment variable cannot change them.
import { createHash } from "node:crypto";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError, getSessionFromCtx } from "better-auth/api";
// The v2 adapter supplies the schema generator for Drizzle 1.x relations.
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { bearer } from "better-auth/plugins/bearer";
import { jwt } from "better-auth/plugins/jwt";
import { twoFactor } from "better-auth/plugins/two-factor";
import { and, eq, inArray, like, or } from "drizzle-orm";
import type { ErasedMember } from "../../domains/account/erasure.ts";
import { CONSENT_SCOPES } from "../../modules/agents/contracts.ts";
import type { Fetch } from "../egress/index.ts";
import type { AuthzFacts } from "../../domains/authz/index.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { Secret } from "@unset-sh/server-kit";
import type { Logger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { atproto, PROVIDER_ID } from "./atproto-plugin.ts";
import type { AuthDatabase } from "./database.ts";
import * as schema from "./schema.ts";
import type { AuthSecrets } from "./secrets.ts";

/** A session ends after this long without use: seven days. */
export const SESSION_EXPIRES_IN_S = 7 * 24 * 60 * 60;
/** A use at least this long after the session's last renewal renews it: one day. */
export const SESSION_UPDATE_AGE_S = 24 * 60 * 60;
/**
 * A sensitive action (adding, renaming or removing a passkey) needs a session signed in this recently: one day,
 * measured from the session's start.
 */
export const SESSION_FRESH_AGE_S = 24 * 60 * 60;

/** A confirmation (a passkey, an authenticator or email code, a backup code) counts this long: five minutes. */
export const STEP_UP_S = 5 * 60;
/** The member's first passkey needs a session signed in this recently, since no assertion can be had yet. */
export const FIRST_PASSKEY_SIGN_IN_S = 10 * 60;
/** Where a confirmation is kept: Better Auth's verification table, under the session that made it. Any method writes it (confirmations.ts). */
export const stepUpKey = (sessionId: string) => `passkey-step-up:${sessionId}`;
/**
 * The value a confirmation is kept with: the user's id, marked when it was an unset.sh passkey assertion, which alone
 * opens what no other method may (`passkeyOnly`, deleting chat history), or a code sent to the member's PDS address,
 * which opens only deleting the account (`forDeletion`).
 */
export const confirmedBy = (userId: string, method: "passkey" | "code" | "deletion"): string =>
  method === "passkey" ? `${userId} passkey` : method === "deletion" ? `${userId} deletion` : userId;
/** The email code sent to this session, hashed, with its failed tries (confirmations.ts). */
export const emailCodeKey = (sessionId: string) => `email-code:${sessionId}`;
/**
 * The email codes sent to one address for one feature today (confirmations.ts), under the address's hash: never the
 * address itself, and not the member's, so a second account cannot reset it.
 */
export const codeMailKey = (feature: string, email: string) =>
  `code-mail:${feature}:${createHash("sha256").update(inbox(email)).digest("hex")}`;

/** The inbox an address delivers to: Gmail ignores dots and a `+tag` in the local part, and googlemail.com is gmail.com. */
function inbox(email: string): string {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  const [local, domain] = [address.slice(0, at), address.slice(at + 1)];
  if (domain !== "gmail.com" && domain !== "googlemail.com") return address;
  return `${local.split("+")[0]?.replaceAll(".", "")}@gmail.com`;
}
/** A member's failed code tries across every code method, for the lockout (confirmations.ts). */
export const codeFailuresKey = (userId: string) => `code-failures:${userId}`;
/** A member's wrong code tries in the day, across every code method, for the daily cap (confirmations.ts). */
export const codeDayKey = (userId: string) => `code-day:${userId}`;
/** The authenticator codes the member confirmed with lately, hashed, so none confirms twice (confirmations.ts). */
export const usedTotpKey = (userId: string) => `totp-used:${userId}`;
/** An assertion made for one chat "Start setup again" hop, whose one-time value it holds, and how long it counts. */
export const chatResetKey = (sessionId: string) => `chat-reset-step-up:${sessionId}`;
export const CHAT_RESET_S = 60;
/** The plugin's assertion route, which would sign in; here it only confirms the member already signed in. */
const VERIFY_AUTHENTICATION = "/passkey/verify-authentication";

/** Better Auth reads these at start, and `telemetry.enabled: false` does not hold once both are set; boot refuses either. */
export const TELEMETRY_VARIABLES = ["BETTER_AUTH_TELEMETRY", "BETTER_AUTH_TELEMETRY_ENDPOINT"] as const;

/** The telemetry variables set in `env`; boot refuses a non-empty list. */
export const telemetryVariablesSet = (env: Record<string, string | undefined>): string[] =>
  TELEMETRY_VARIABLES.filter((name) => env[name] !== undefined);

export type AuthOptions = {
  readonly database: AuthDatabase;
  /**
   * The single secret from before versioned secrets (BETTER_AUTH_SECRET_FILE). Alone, it signs the session token the
   * bearer plugin accepts and encrypts; beside `secrets`, it only opens data encrypted before them.
   */
  readonly secret?: Secret | undefined;
  /**
   * Better Auth's versioned secrets (BETTER_AUTH_SECRETS_FILE), the current first: the current signs session tokens
   * and encrypts, every listed version still decrypts. A new current version ends every session signed before it.
   */
  readonly secrets?: AuthSecrets | undefined;
  /** Web's origin, the one trusted origin: a request that carries a cookie must come from it. */
  readonly webOrigin: string;
  readonly grant: Grant;
  /** Where a sign-in records that the member owns their profile and account (domains/authz). */
  readonly facts: Pick<AuthzFacts, "recordProfileOwner" | "recordAccountOwner">;
  /**
   * Erases what unset.sh keeps about a member outside Better Auth's own tables (domains/account/erasure.ts), before
   * Better Auth deletes the user. Throws when a step did not finish; the user then stays, so the member can try again.
   */
  readonly erase: (member: ErasedMember, deadline: AbortSignal) => Promise<void>;
  /**
   * Draws a new member's pending chat account after Better Auth inserts their atproto account; absent where chat is not
   * configured, so no chat row exists there (domains/chat/account.ts createChatAccountMaker `draw`).
   */
  readonly drawChatAccount?: (did: Did) => Promise<void>;
  /** Fetches an agent's Client ID Metadata Document through the egress guard (policy agentClientMetadata). */
  readonly clientMetadataFetch: Fetch;
  readonly log: Logger;
};

/** How long an erasure may take: chat-admin's 5 s, the grant's revoke and the authorization engine, with room. */
const ERASE_DEADLINE_MS = 20_000;

/** Deletes the verification rows kept under `keys`, and the member's used-code tombstones (`usedTotpKey` plus a code hash). */
export async function forgetVerifications(db: AuthDatabase["db"], userId: string, keys: readonly string[]) {
  await db
    .delete(schema.verification)
    .where(
      or(
        inArray(schema.verification.identifier, [...keys]),
        like(schema.verification.identifier, `${usedTotpKey(userId)}:%`),
      ),
    );
}

/** The scopes an agent may ask for: each tool's (modules/agents/contracts.ts), and a refresh token to stay connected. */
const OAUTH_SCOPES = [...CONSENT_SCOPES];

/** Where agents reach Unset's MCP server: web's origin, which forwards it to backend (modules/agents). */
export const agentResource = (webOrigin: string) => `${webOrigin}/mcp`;

/** The page that signs an agent's member in and asks them to allow it (web routes/connect). */
export const AGENT_CONNECT_PAGE = "/connect";

export function createAuth(options: AuthOptions) {
  const { log } = options;
  if (options.secret === undefined && options.secrets === undefined) throw new Error("Better Auth has no secret");
  const { db } = options.database;
  /** The member behind a Better Auth user: their DID from the atproto account, and every session id they have. */
  async function memberOf(userId: string): Promise<ErasedMember> {
    const [linked] = await db
      .select({ did: schema.account.accountId })
      .from(schema.account)
      .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, PROVIDER_ID)));
    const did = parseDid(linked?.did ?? "");
    // Every user is created with its atproto account (atproto-plugin.ts `atprotoCallback`); one without is refused.
    if (did === null) throw new Error("erase: the user has no atproto account");
    const sessions = await db
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(eq(schema.session.userId, userId));
    return { userId, did, sessionIds: sessions.map((row) => row.id) };
  }
  return betterAuth({
    appName: "Unset",
    baseURL: options.webOrigin,
    secret: options.secret?.reveal(),
    secrets: options.secrets?.reveal(),
    database: drizzleAdapter(options.database.db, { provider: "pg", schema, schemaName: "auth", camelCase: true }),
    trustedOrigins: [options.webOrigin],
    emailAndPassword: { enabled: false },
    // Account deletion is Better Auth's `deleteUser`, with a delete token accounts.ts mints after the route's fresh
    // confirmation. `beforeDelete` erases the rest first; when it throws, nothing is deleted. No mail is sent.
    // `emailVerified` holds the member's PDS's last answer on whether their email is confirmed and `emailCheckedAt`
    // when it gave it (null: never; domains/identity/email.ts). `legalTerms`, `legalPrivacy` and `legalAcceptedAt` are
    // the versions the member last agreed to and when. Server-only (`input: false`).
    user: {
      additionalFields: {
        emailCheckedAt: { type: "date", required: false, input: false },
        legalTerms: { type: "string", required: false, input: false },
        legalPrivacy: { type: "string", required: false, input: false },
        legalAcceptedAt: { type: "date", required: false, input: false },
        // The address the member chose for confirmation codes, and when they proved it with a code; null until then.
        securityEmail: { type: "string", required: false, input: false },
        securityEmailVerifiedAt: { type: "date", required: false, input: false },
      },
      deleteUser: {
        enabled: true,
        beforeDelete: async (user) => {
          const member = await memberOf(user.id);
          await options.erase(member, AbortSignal.timeout(ERASE_DEADLINE_MS));
          // Passkey step-ups kept under the member's sessions (`stepUpKey`). Registration challenges last five minutes and are not looked for here.
          const keys = [
            ...member.sessionIds.flatMap((id) => [stepUpKey(id), chatResetKey(id), emailCodeKey(id)]),
            codeFailuresKey(user.id),
            codeDayKey(user.id),
          ];
          await forgetVerifications(db, user.id, keys);
        },
      },
    },
    account: { accountLinking: { enabled: false, disableImplicitLinking: true } },
    // The DID whose token set the session rides on; migration 0006 deletes the session with that token set.
    session: {
      additionalFields: { did: { type: "string", required: true, input: false } },
      // Sliding expiry written out so an upgrade cannot change it: a session ends after SESSION_EXPIRES_IN_S without
      // use, and a use after SESSION_UPDATE_AGE_S since the last renewal moves its end forward.
      expiresIn: SESSION_EXPIRES_IN_S,
      updateAge: SESSION_UPDATE_AGE_S,
      freshAge: SESSION_FRESH_AGE_S,
    },
    // The plugin creates a session after every assertion. Here an assertion is a step-up within the caller's session,
    // so none is made and the plugin answers UNABLE_TO_CREATE_SESSION (passkeys.ts).
    databaseHooks: {
      account: {
        create: {
          after: async (account) => {
            const did = parseDid(account.accountId);
            if (did !== null) await options.drawChatAccount?.(did);
          },
        },
      },
      session: {
        create: { before: async (_session, ctx) => (ctx?.path === VERIFY_AUTHENTICATION ? false : undefined) },
      },
    },
    telemetry: { enabled: false },
    // Web is the only caller, so a limit keyed on its address would throttle every member together. Web's own request gate limits members.
    rateLimit: { enabled: false },
    advanced: {
      // Explicit, so NODE_ENV=test or TEST cannot turn the origin check off.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: { disableIpTracking: true },
      // Members are keyed by a UUID that Postgres makes (docs/api-conventions.md "Identifiers").
      database: { generateId: "uuid" },
    },
    // Better Auth's messages can carry request data, so only their level is logged.
    logger: { level: "warn", log: (level) => log.warn("auth.library", { kind: level }) },
    // Only a signed token is accepted (atproto-plugin.ts `signedToken`); the bearer plugin would otherwise sign an unsigned token itself.
    plugins: [
      bearer({ requireSignature: true }),
      // Agents: an OAuth 2.1 server for MCP clients, with access tokens bound to the MCP resource. Clients identify by
      // a Client ID Metadata Document fetched only from public addresses; dynamic registration is off. Only the paths
      // modules/agents lists are reachable, through web.
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: agentResource(options.webOrigin),
        loginPage: AGENT_CONNECT_PAGE,
        consentPage: AGENT_CONNECT_PAGE,
        scopes: OAUTH_SCOPES,
        allowDynamicClientRegistration: false,
      }),
      cimd({ fetchClientMetadataResource: options.clientMetadataFetch, metadataProfile: "mcp-2026-07-28" }),
      atproto(options.grant, options.facts),
      // Passkeys and security keys (WebAuthn) with web's host as relying party. Every use asks for user verification,
      // so a passkey alone is two factors; a key that cannot verify its user is refused. Discoverable.
      // An authenticator app (TOTP) and backup codes as further ways to confirm, reached only through `auth.api`
      // (confirmations.ts). `disableTwoFactor` and the `otp` method swap sessions and are not used; email codes are
      // this app's own. No password exists here, so none is asked (`allowPasswordless`).
      twoFactor({ issuer: "Unset", allowPasswordless: true }),
      passkey({
        rpName: "Unset",
        rpID: new URL(options.webOrigin).hostname,
        origin: options.webOrigin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        registration: { extensions: registrationExtensions },
        authentication: {
          // Runs once the assertion verified, before the plugin would sign in. The credential must be the caller's
          // own (the plugin checks only that it exists); then the assertion is kept against the caller's session.
          afterVerification: async ({ ctx, verification }) => {
            const current = await getSessionFromCtx(ctx);
            if (current === null)
              throw new APIError("UNAUTHORIZED", { message: "No session", code: "SESSION_REQUIRED" });
            const used = await ctx.context.adapter.findOne<{ userId: string }>({
              model: "passkey",
              where: [{ field: "credentialID", value: verification.authenticationInfo.credentialID }],
            });
            if (used?.userId !== current.user.id) {
              throw new APIError("FORBIDDEN", { message: "Not the caller's passkey", code: "PASSKEY_NOT_OWNED" });
            }
            await ctx.context.internalAdapter.createVerificationValue({
              identifier: stepUpKey(current.session.id),
              value: confirmedBy(current.user.id, "passkey"),
              expiresAt: new Date(Date.now() + STEP_UP_S * 1000),
            });
          },
        },
      }),
    ],
  });
}

/**
 * Security keys and Windows Hello turn PRF on only when it is asked for at creation, and the chat unlocks with it.
 * The simplewebauthn input type has no `prf`, so naming it here passes the type without a cast.
 */
const registrationExtensions = { credProps: true, prf: {} };

export type Auth = ReturnType<typeof createAuth>;
