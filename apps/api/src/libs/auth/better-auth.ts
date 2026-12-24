// Better Auth behind the Unset session: the bearer plugin, the `atproto` plugin and the passkey plugin. Its HTTP
// handler is not mounted; the internal API calls `auth.api.*` from its own routes, so no Better Auth route is
// reachable. Web keeps the session token in its own cookie and sends it as `Authorization: Bearer`.
// Options that have a default are set anyway, so an upgrade or an environment variable cannot change them.
import { createHash } from "node:crypto";
import { domainToASCII } from "node:url";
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
import { inArray, like, or } from "drizzle-orm";
import { CONSENT_SCOPES } from "../../modules/agents/contracts.ts";
import type { ConfirmedFor } from "../../modules/security/passkey/contracts.ts";
import { BROWSER_NONCE_HEADER, SESSION_USE } from "../../modules/session/contracts.ts";
import type { Fetch } from "../egress/index.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import type { Secret } from "@unset-sh/server-kit";
import type { Logger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { atproto } from "./atproto-plugin.ts";
import type { AuthDatabase } from "./database.ts";
import { createSignInAttempts } from "./sign-in-attempts.ts";
import * as schema from "@unset-sh/db/auth-schema";
import type { AuthSecrets } from "./secrets.ts";

/**
 * A session ends at most this long after its last use: seven days. A use moves its end only once a day
 * (SESSION_UPDATE_AGE_S), so it can be up to a day less.
 */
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
/** How a member confirmed: with a passkey, or a code from an authenticator app, a backup list or an email. */
export type ConfirmedWith = "passkey" | "authenticator" | "backup" | "email";
/** One of the member's own ways to confirm: which passkey, app, list of backup codes or address (confirmations.ts). */
export type Way = { readonly method: ConfirmedWith; readonly id: string };
/** The value a confirmation is kept with: whose it is, the way that made it, and what for. */
export const confirmedBy = (userId: string, { method, id }: Way, purpose?: ConfirmedFor): string =>
  `${userId} ${method} ${id}${purpose === undefined ? "" : ` for ${purpose}`}`;
/** The way and purpose in such a value of `userId`'s, or null for any other, one that names no way included. */
export function confirmationIn(userId: string, value: string): { way: Way; purpose: string | undefined } | null {
  const [, whose, method, id, purpose] =
    /^(\S+) (passkey|authenticator|backup|email) (\S+)(?: for (\S+))?$/.exec(value) ?? [];
  if (whose !== userId || method === undefined || id === undefined) return null;
  return { way: { method: method as ConfirmedWith, id }, purpose };
}

type VerificationRow = { identifier: string; value: string; expiresAt: Date };

/**
 * Writes a verification row, throwing when Better Auth answers null: a database hook refused it and nothing was kept,
 * so the step that needed the row must not go on as if it were.
 */
export async function keepVerification(
  adapter: { createVerificationValue: (row: VerificationRow) => unknown },
  row: VerificationRow,
): Promise<void> {
  if ((await adapter.createVerificationValue(row)) === null) throw new Error("auth: the verification row was not kept");
}
/** The email code sent to this session, hashed, with its failed tries (confirmations.ts). */
export const emailCodeKey = (sessionId: string) => `email-code:${sessionId}`;
/**
 * The email codes sent to one address for one feature today (confirmations.ts), under the address's hash: never the
 * address itself, and not the member's, so a second account cannot reset it.
 */
export const codeMailKey = (feature: string, email: string) =>
  `code-mail:${feature}:${createHash("sha256").update(inbox(email)).digest("hex")}`;
/** The codes to confirm with that one session asked for today (confirmations.ts). */
export const codeMailSessionKey = (sessionId: string) => `code-mail-session:${sessionId}`;

/**
 * The inbox an address most likely delivers to, whatever its spelling: letter case, compatibility forms and the domain's
 * Unicode or `xn--` form do not matter, nor does a `+tag`, which most providers ignore; where one does not, its addresses
 * share a day's codes and nothing else. Gmail also ignores dots, and googlemail.com is gmail.com. The domain is mapped
 * as the mailer maps it (UTS 46), so both mean the same host. Only for counting: a code goes to the address as written.
 */
function inbox(email: string): string {
  const address = email.trim();
  const at = address.lastIndexOf("@");
  const written = address.slice(0, at).normalize("NFKC").toLowerCase();
  // One that begins with a plus sign has no name before its tag, so it is taken whole.
  const local = written.split("+")[0] || written;
  const host = address.slice(at + 1);
  const domain = (domainToASCII(host) || host.toLowerCase()).replace(/\.$/, "");
  if (domain !== "gmail.com" && domain !== "googlemail.com") return `${local}@${domain}`;
  return `${local.replaceAll(".", "")}@gmail.com`;
}
/** A session's failed code tries in a row across every code method, for the lockout (confirmations.ts). */
export const codeFailuresKey = (sessionId: string) => `code-failures:${sessionId}`;
/** Wrong code tries in the day across every code method: one session's, and all of the member's (confirmations.ts). */
export const codeSessionDayKey = (sessionId: string) => `code-day-session:${sessionId}`;
export const codeDayKey = (userId: string) => `code-day:${userId}`;
/** The authenticator codes the member confirmed with lately, hashed, so none confirms twice (confirmations.ts). */
export const usedTotpKey = (userId: string) => `totp-used:${userId}`;
/** An assertion made for one chat "Start setup again" hop, whose one-time value it holds, and how long it counts. */
export const chatResetKey = (sessionId: string) => `chat-reset-step-up:${sessionId}`;
export const CHAT_RESET_S = 60;
export const JWKS_ROTATION_S = 90 * 24 * 60 * 60;
export const JWKS_GRACE_S = 30 * 24 * 60 * 60;
/** That a deletion under way leaves records unset may not delete (accounts.ts); it does not say which or where. */
export const recordsLeftKey = (userId: string) => `records-left:${userId}`;
/** A member's request to delete their account without a confirmation, holding when it was made (deletion-requests.ts). */
export const deletionRequestKey = (userId: string) => `account-delete-request:${userId}`;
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
  /**
   * Erases everything unset.sh keeps about a user but the user row itself (user-erasure.ts), before Better Auth deletes
   * it. Throws when a step did not finish; the user then stays, and the retry finishes it.
   */
  readonly erase: (userId: string) => Promise<void>;
  /** Takes an erasure the member came back from off record, at each sign-in; a failure fails the sign-in. */
  readonly returned: (did: Did, signedUp: boolean) => Promise<void>;
  /** Whether the DID's account is being deleted by its member, which refuses the sign-in. */
  readonly deleting: (did: Did) => Promise<boolean>;
  /**
   * Draws a new member's pending chat account after Better Auth inserts their atproto account; absent where chat is not
   * configured, so no chat row exists there (domains/chat/account.ts createChatAccountMaker `draw`).
   */
  readonly drawChatAccount?: (did: Did) => Promise<void>;
  /** Fetches an agent's Client ID Metadata Document through the egress guard (policy agentClientMetadata). */
  readonly clientMetadataFetch: Fetch;
  readonly log: Logger;
};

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
  return betterAuth({
    appName: "unset",
    baseURL: options.webOrigin,
    secret: options.secret?.reveal(),
    secrets: options.secrets?.reveal(),
    // `transaction`: Better Auth writes the user and their atproto account together, and deletes them together. Without
    // it each statement stands alone, and a stop between two leaves a user that no sign-in reaches and that keeps its
    // address from the next one. Its `after` hooks run once the transaction is over, so one may use another connection.
    database: drizzleAdapter(options.database.db, {
      provider: "pg",
      schema,
      schemaName: "auth",
      camelCase: true,
      transaction: true,
    }),
    trustedOrigins: [options.webOrigin],
    emailAndPassword: { enabled: false },
    // Account deletion is Better Auth's `deleteUser`, with a delete token accounts.ts mints after the route's fresh
    // confirmation. `beforeDelete` erases the rest first; when it throws, nothing is deleted. No mail is sent.
    // `emailVerified` holds the member's PDS's last answer on whether their email is confirmed and `emailCheckedAt`
    // when it gave it (null: never; shared/identity/email.ts). `legalTerms`, `legalPrivacy` and `legalAcceptedAt` are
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
        beforeDelete: (user) => options.erase(user.id),
      },
    },
    account: { accountLinking: { enabled: false, disableImplicitLinking: true } },
    // The member's DID. Their grant is another matter: it may end and be renewed while the session goes on.
    session: {
      // `arrived`: the browser has used the session, so the answer that brought it is there (sign-in-attempts.ts).
      additionalFields: {
        did: { type: "string", required: true, input: false },
        arrived: { type: "boolean", required: true, input: false, defaultValue: false },
        // Until then: the key of the browser it was made for (oauth/grant.ts `browserKey`), the only one it arrives in.
        browser: { type: "string", required: false, input: false, returned: false },
      },
      // Sliding expiry written out so an upgrade cannot change it: a session ends SESSION_EXPIRES_IN_S after its
      // last renewal, and a use after SESSION_UPDATE_AGE_S since the last renewal moves its end forward.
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
        create: { before: (_session, ctx) => Promise.resolve(ctx?.path === VERIFY_AUTHENTICATION ? false : undefined) },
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
      jwt({ disableSettingJwtHeader: true, jwks: { rotationInterval: JWKS_ROTATION_S, gracePeriod: JWKS_GRACE_S } }),
      mcp({
        resource: agentResource(options.webOrigin),
        loginPage: AGENT_CONNECT_PAGE,
        consentPage: AGENT_CONNECT_PAGE,
        scopes: OAUTH_SCOPES,
        allowDynamicClientRegistration: false,
      }),
      cimd({ fetchClientMetadataResource: options.clientMetadataFetch, metadataProfile: "mcp-2026-07-28" }),
      atproto(options.grant, options.returned, options.deleting, createSignInAttempts(options.database), options.log),
      // Passkeys and security keys (WebAuthn) with web's host as relying party. Every use asks for user verification,
      // so a passkey alone is two factors; a key that cannot verify its user is refused. Discoverable.
      // An authenticator app (TOTP) and backup codes as further ways to confirm, reached only through `auth.api`
      // (confirmations.ts). `disableTwoFactor` and the `otp` method swap sessions and are not used; email codes are
      // this app's own. No password exists here, so none is asked (`allowPasswordless`).
      twoFactor({ issuer: "unset", allowPasswordless: true }),
      passkey({
        rpName: "unset",
        rpID: new URL(options.webOrigin).hostname,
        origin: options.webOrigin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        registration: { extensions: registrationExtensions, supportedAlgorithmIDs: PASSKEY_ALGORITHMS },
        authentication: {
          // Runs once the assertion verified, before the plugin would sign in. The credential must be the caller's
          // own (the plugin checks only that it exists). passkeys.ts then keeps the confirmation, once.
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

/** Ed25519, ES256 and RS256, in that order: SimpleWebAuthn 13's default, pinned so a library update cannot change it. */
export const PASSKEY_ALGORITHMS = [-8, -7, -257];

export type Auth = ReturnType<typeof createAuth>;

/** How the first use of the session these headers bring was settled: `unfinished`, it was made for another browser. */
const firstUses = new WeakMap<Headers, "arrived" | "unfinished">();

/** Whether the session these headers brought ended because its sign-in was not this browser's. */
export const signInUnfinished = (headers: Headers): boolean => firstUses.get(headers) === "unfinished";

/**
 * The caller's session, or null when there is none. The request that brings a session for the first time settles whether
 * it is this browser's (sign-in-attempts.ts `arrive`); one that does not say which browser it comes from gets null. Only
 * a session that counts is used by this, which moves its end once a day. Throws StoreError as `lookAtSession` does.
 */
export async function readSession(auth: Auth, headers: Headers) {
  const found = await lookAtSession(auth, headers);
  if (found === null) return null;
  if (!found.session.arrived) {
    const browser = headers.get(BROWSER_NONCE_HEADER);
    const answer = await auth.api
      .atprotoArrived({ body: { session: found.session.id, ...(browser === null ? {} : { browser }) } })
      .catch((cause: unknown) => Promise.reject(new StoreError("store.unavailable", { cause })));
    if (answer === "other_browser") firstUses.set(headers, "unfinished");
    if (answer !== "arrived") return null;
  }
  firstUses.set(headers, "arrived");
  // As Better Auth 1.7.30 reckons it (dist/api/routes/session.mjs, `shouldBeUpdated`), so it is asked again once a day.
  const lastMoved = found.session.expiresAt.getTime() - SESSION_EXPIRES_IN_S * 1000;
  const due = lastMoved + SESSION_UPDATE_AGE_S * 1000 <= Date.now();
  return due && headers.get(SESSION_USE) !== "none" ? storedSession(auth, headers, "renew") : found;
}

/**
 * The session these headers bring as it is stored, with no question about the browser and its end left where it is: for
 * a look of the API's own.
 */
export const lookAtSession = (auth: Auth, headers: Headers) => storedSession(auth, headers, "leave");

/**
 * Always read from the database, so a session that ended elsewhere is seen on the next request. Throws StoreError when
 * the database cannot say, which is not "no session": Better Auth 1.7.30 answers whatever its adapter threw with a
 * server error of its own (dist/api/routes/session.mjs, `getSession`). `disableRefresh` answers before the write there
 * that moves the session's end.
 */
async function storedSession(auth: Auth, headers: Headers, end: "renew" | "leave") {
  try {
    return await auth.api.getSession({
      headers,
      query: { disableCookieCache: true, disableRefresh: end === "leave" },
    });
  } catch (error) {
    if (error instanceof APIError && error.status === "INTERNAL_SERVER_ERROR") {
      throw new StoreError("store.unavailable", { cause: error });
    }
    throw error;
  }
}

/** The codes Better Auth 1.7.30 and its plugins refuse a call with when they found no session. */
const SESSIONLESS = new Set<unknown>(["UNAUTHORIZED", "SESSION_REQUIRED", "INVALID_TWO_FACTOR_COOKIE"]);

/**
 * Runs a Better Auth call that finds the caller's session for itself. When its own read fails it says there is none
 * (dist/api/routes/session.mjs, `getSessionFromCtx`), which would sign the member out while the database is away. So
 * that refusal stands only once the database says so too; otherwise this throws StoreError.
 */
export async function asCaller<T>(auth: Auth, headers: Headers, call: () => Promise<T>): Promise<T> {
  // Better Auth's own read asks nothing about the browser, so a session's first use is settled before it.
  if (firstUses.get(headers) !== "arrived" && (await readSession(auth, headers)) === null)
    throw new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "No session" });
  try {
    return await call();
  } catch (error) {
    const refused = error instanceof APIError && SESSIONLESS.has((error.body as { code?: unknown } | undefined)?.code);
    if (refused && (await readSession(auth, headers)) !== null) {
      throw new StoreError("store.unavailable", { cause: error });
    }
    throw error;
  }
}
