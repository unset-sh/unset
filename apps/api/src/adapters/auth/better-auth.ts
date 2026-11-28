// Better Auth in backend (org-0015; first slice §3): the Unset session, on Better Auth 1.7.25 with the bearer plugin,
// the `atproto` plugin and the passkey plugin (@better-auth/passkey 1.7.25). Its HTTP handler is not mounted: the internal API calls `auth.api.*` from its own routes, which
// carry the contract (documented at /openapi/json), so no Better Auth route is reachable in this slice. Web keeps the
// session token in its own cookie and sends it as `Authorization: Bearer`; Better Auth's cookies never leave backend.
// Every option below that has a default is set anyway, so an upgrade or an environment variable cannot change it
// (better-auth 1.7.25 dist/context/create-context.mjs; @better-auth/core dist/types/init-options.d.mts).
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
// Better Auth 1.7.25's v2 adapter supplies the schema generator for Drizzle 1.x relations.
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { bearer } from "better-auth/plugins/bearer";
import type { AccessFacts } from "../../domains/access/index.ts";
import type { Secret } from "../../shared/config/index.ts";
import type { Logger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { atproto } from "./atproto-plugin.ts";
import type { AuthDatabase } from "./database.ts";
import * as schema from "./schema.ts";

/** A session ends after this long without use: seven days, Better Auth's default until 2026-11-25. */
export const SESSION_EXPIRES_IN_S = 7 * 24 * 60 * 60;
/** A use at least this long after the session's last renewal renews it: one day, the same default. */
export const SESSION_UPDATE_AGE_S = 24 * 60 * 60;
/**
 * A sensitive action (adding, renaming or removing a passkey now; deleting the account later) needs a session signed
 * in this recently: one day, Better Auth's default `freshAge`, measured from the session's start (better-auth 1.7.25
 * dist/api/routes/session.mjs `freshSessionMiddleware`). Alex, 2026-11-26: this once-a-day check, and no idle check.
 */
export const SESSION_FRESH_AGE_S = 24 * 60 * 60;

/**
 * Better Auth reads these at start, and `telemetry.enabled: false` does not hold once both are set
 * (@better-auth/telemetry 1.7.25 dist/index.mjs `createTelemetry`; spike (i)). Backend refuses to start with either.
 */
export const TELEMETRY_VARIABLES = ["BETTER_AUTH_TELEMETRY", "BETTER_AUTH_TELEMETRY_ENDPOINT"] as const;

/** The telemetry variables set in `env`; boot refuses a non-empty list. */
export const telemetryVariablesSet = (env: Record<string, string | undefined>): string[] =>
  TELEMETRY_VARIABLES.filter((name) => env[name] !== undefined);

export type AuthOptions = {
  readonly database: AuthDatabase;
  /** Signs the session token the bearer plugin accepts; Alex places it (BETTER_AUTH_SECRET_FILE). */
  readonly secret: Secret;
  /** Web's origin, the one trusted origin: a request that carries a cookie must come from it. */
  readonly webOrigin: string;
  readonly grant: Grant;
  /** Where a sign-in records that the member owns their profile and account (domains/access). */
  readonly facts: Pick<AccessFacts, "recordProfileOwner" | "recordAccountOwner">;
  readonly log: Logger;
};

export function createAuth(options: AuthOptions) {
  const { log } = options;
  return betterAuth({
    appName: "Unset",
    baseURL: options.webOrigin,
    secret: options.secret.reveal(),
    database: drizzleAdapter(options.database.db, { provider: "pg", schema, schemaName: "auth", camelCase: true }),
    trustedOrigins: [options.webOrigin],
    emailAndPassword: { enabled: false },
    account: { accountLinking: { enabled: false, disableImplicitLinking: true } },
    // The DID whose token set the session rides on; migration 0006 deletes the session with that token set.
    session: {
      additionalFields: { did: { type: "string", required: true, input: false } },
      // Better Auth's sliding expiry (Alex, 2026-11-24), written out so an upgrade cannot change it unseen: a session
      // ends after SESSION_EXPIRES_IN_S without use, and a use at least SESSION_UPDATE_AGE_S after the last renewal
      // moves its end forward (better-auth 1.7.25 dist/api/routes/session.mjs, `shouldBeUpdated`).
      expiresIn: SESSION_EXPIRES_IN_S,
      updateAge: SESSION_UPDATE_AGE_S,
      freshAge: SESSION_FRESH_AGE_S,
    },
    telemetry: { enabled: false },
    // Web is the only caller, so every request has web's address: a limit keyed on it would throttle every member
    // together, and Better Auth would store it on each session. Web's own request gate limits members.
    rateLimit: { enabled: false },
    advanced: {
      // Explicit, so NODE_ENV=test or TEST cannot turn the origin check off (create-context.mjs `skipOriginCheck`).
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: { disableIpTracking: true },
      // Members are keyed by a UUID that Postgres makes (migration 0007; docs/api-conventions.md "Identifiers").
      database: { generateId: "uuid" },
    },
    // Better Auth's messages can carry request data, so only their level is logged.
    logger: { level: "warn", log: (level) => log.warn("auth.library", { kind: level }) },
    // Only a signed token is accepted (atproto-plugin.ts `signedToken`). Without this the bearer plugin signs an unsigned
    // token itself (better-auth 1.7.25 dist/plugins/bearer/index.mjs), so the raw `auth.session.token` would work alone.
    plugins: [
      bearer({ requireSignature: true }),
      atproto(options.grant, options.facts),
      // Passkeys and security keys, both WebAuthn credentials, held to web's origin and its host as the relying party
      // (@better-auth/passkey 1.7.25 dist/index.mjs `getRpID`, `getExpectedOrigins`). Every use asks for user
      // verification (a face, a fingerprint or the key's PIN), so a passkey alone is two factors (NIST SP 800-63B
      // rev 4, AAL2); a key that cannot verify its user is refused. Discoverable, so it can later sign in by itself.
      passkey({
        rpName: "Unset",
        rpID: new URL(options.webOrigin).hostname,
        origin: options.webOrigin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
