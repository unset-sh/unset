// The Unset-owned Better Auth plugin `atproto`. Better Auth owns the Unset session; AT Protocol OAuth stays in the
// OAuth client (src/libs/atproto/oauth/), which this plugin reaches only through the `Grant` port. Every endpoint
// is server-only: it is called through `auth.api.*` by the internal API and has no URL.
//
// TOTP is a step-up method only (confirmations.ts), never a sign-in factor: the two-factor plugin gates only the
// email, username and phone-number sign-in paths, not a session made here.
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { BetterAuthPlugin, StandardSchemaV1 } from "better-auth";
import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { makeSignature } from "better-auth/crypto";
import type { AuthzFacts } from "../../shared/authz/index.ts";
import { type Did, MAX_ACCOUNT_NAME, parseDid } from "../../shared/identity/index.ts";
import { type Logger, warnOf } from "../../shared/log/index.ts";
import {
  BROWSER_NONCE,
  type FinishFailure,
  type FinishResult,
  type Grant,
  type StartResult,
} from "../atproto/oauth/grant.ts";

export const PROVIDER_ID = "atproto";
/** The longest callback query web relays. */
const QUERY_MAX = 4096;

/**
 * Better Auth's `user.email` is required and unique, so it holds a fixed address derived from the DID under the
 * reserved `.invalid` domain (RFC 2606): it never receives mail and is never used to match or contact anyone. A hash,
 * so the value is not the DID in disguise. Migration 0007 refuses any other shape.
 */
export const placeholderEmail = (did: Did): string => `${createHash("sha256").update(did).digest("hex")}@did.invalid`;

/**
 * The session token web keeps: Better Auth's token and its HMAC under BETTER_AUTH_SECRET, `<token>.<signature>`, the
 * value Better Auth's own session cookie carries. The bearer plugin accepts only this form (better-auth.ts), so a copy
 * of the `auth.session` table is not a credential without the secret.
 */
const signedToken = async (token: string, secret: string): Promise<string> =>
  `${token}.${await makeSignature(token, secret)}`;

export type CompleteResult =
  | { readonly ok: true; readonly sessionToken: string; readonly expiresAt: Date }
  | { readonly ok: false; readonly reason: FinishFailure | "deleting" };
export type SignOutResult = { readonly ok: true } | { readonly ok: false; readonly reason: "failed" };

/**
 * A body of one non-empty string field of at most `max` characters and the browser's nonce (BROWSER_NONCE), as a
 * Standard Schema so the plugin needs no schema library. The internal API's TypeBox schemas check the same bounds first.
 */
function withNonce<K extends string>(key: K, max: number): StandardSchemaV1<Record<K | "nonce", string>> {
  return {
    "~standard": {
      version: 1,
      vendor: "unset",
      validate(value) {
        const body = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
        const [field, nonce] = [body[key], body.nonce];
        if (typeof field !== "string" || field.length === 0 || field.length > max) {
          return { issues: [{ message: `${key}: a string of 1 to ${max} characters` }] };
        }
        if (typeof nonce !== "string" || !BROWSER_NONCE.test(nonce)) {
          return { issues: [{ message: "nonce: 32 bytes of base64url" }] };
        }
        return { value: { [key]: field, nonce } as Record<K | "nonce", string> };
      },
    },
  };
}

/** The longest browser name a session keeps (utils/device-label.ts). */
const DEVICE_MAX = 100;

type CallbackBody = { query: string; nonce: string; device?: string; address?: string };

/**
 * The callback's body: `withNonce("query")`, the browser's name, and the address web saw it sign in from, a literal IP
 * address with no port. Web sends an address only where it knows the visitor's own.
 */
const callbackBody: StandardSchemaV1<CallbackBody> = {
  "~standard": {
    version: 1,
    vendor: "unset",
    async validate(value) {
      const checked = await withNonce("query", QUERY_MAX)["~standard"].validate(value);
      if (checked.issues) return checked;
      const body = value as Record<string, unknown>;
      const { device, address } = body;
      if (device !== undefined && (typeof device !== "string" || device.length > DEVICE_MAX)) {
        return { issues: [{ message: `device: at most ${DEVICE_MAX} characters` }] };
      }
      if (address !== undefined && (typeof address !== "string" || isIP(address) === 0)) {
        return { issues: [{ message: "address: an IP address" }] };
      }
      return {
        value: {
          ...checked.value,
          ...(device === undefined ? {} : { device }),
          ...(address === undefined ? {} : { address }),
        },
      };
    },
  },
};

/** A body of the browser's nonce alone, checked as `withNonce` checks it. */
const nonceOnly: StandardSchemaV1<{ nonce: string }> = {
  "~standard": {
    version: 1,
    vendor: "unset",
    validate(value) {
      const nonce = typeof value === "object" && value !== null ? (value as Record<string, unknown>).nonce : undefined;
      if (typeof nonce !== "string" || !BROWSER_NONCE.test(nonce)) {
        return { issues: [{ message: "nonce: 32 bytes of base64url" }] };
      }
      return { value: { nonce } };
    },
  },
};

export function atproto(
  grant: Grant,
  facts: Pick<AuthzFacts, "recordProfileOwner" | "recordAccountOwner">,
  returned: (did: Did, signedUp: boolean) => Promise<void>,
  deleting: (did: Did) => Promise<boolean>,
  log: Logger,
) {
  return {
    id: "atproto",
    endpoints: {
      /** Starts a sign-in for a handle and answers the authorization server's URL. */
      atprotoSignIn: createAuthEndpoint.serverOnly(
        { method: "POST", body: withNonce("handle", MAX_ACCOUNT_NAME) },
        async (ctx): Promise<StartResult> =>
          grant.start(ctx.body.handle, ctx.body.nonce, ctx.request?.signal ?? AbortSignal.timeout(15_000)),
      ),
      /** Starts creating an account at the sign-up server and answers its URL; the callback signs the new account in. */
      atprotoSignUp: createAuthEndpoint.serverOnly(
        { method: "POST", body: nonceOnly },
        async (ctx): Promise<StartResult> =>
          grant.create(ctx.body.nonce, ctx.request?.signal ?? AbortSignal.timeout(15_000)),
      ),
      /**
       * Completes a sign-in from the callback's query: the account found by its DID, or a new user and account, then a
       * session on that DID's token set. Matching is on the DID alone (`providerId` atproto, `accountId` the DID).
       */
      atprotoCallback: createAuthEndpoint.serverOnly(
        { method: "POST", body: callbackBody },
        async (ctx): Promise<CompleteResult> => {
          const adapter = ctx.context.internalAdapter;
          const outcome = await grant.signingIn(
            async (): Promise<
              | CompleteResult
              | Exclude<FinishResult, { ok: true }>
              | { ok: false; reason: "failed" | "deleting"; stray: Did }
            > => {
              const finished = await grant.finish(new URLSearchParams(ctx.body.query), ctx.body.nonce);
              if (!finished.ok) return finished;
              const { did } = finished;
              const key = { providerId: PROVIDER_ID, accountId: did };
              let account = await adapter.findAccountByKey(key);
              const signedUp = account === null;
              // Until the old account is gone, whoever deleted it cannot come back to it. The new grant ends below.
              if (account !== null) {
                const unfinished = await deleting(did).catch(warnOf(log, "auth.deletion_unread"));
                if (unfinished !== false)
                  return { ok: false, reason: unfinished === undefined ? "failed" : "deleting", stray: did };
              }
              if (account === null) {
                try {
                  const created = await adapter.createOAuthUser(
                    { name: "", email: placeholderEmail(did), emailVerified: false },
                    { providerId: PROVIDER_ID, accountId: did },
                  );
                  account = created.account;
                } catch (cause) {
                  // A second callback for the same new DID created it first; the unique key (migration 0006) refused ours.
                  account = await adapter.findAccountByKey(key);
                  if (account === null) throw cause;
                }
              }
              const { id: accountId, userId } = account;
              // The member owns their profile and account in the authorization engine before any session exists,
              // so a session never meets either one it cannot reach. Only then is an erasure on record forgotten, so
              // people search lists them again and the retry leaves them, and the account's updatedAt marks the
              // sign-in for the abandoned sign-up sweep, outliving the session. Not recorded: no session, and the
              // erasure stays; the next sign-in records them.
              try {
                await Promise.all([facts.recordProfileOwner(did), facts.recordAccountOwner(did)]);
                await adapter.updateAccount(accountId, { updatedAt: new Date() });
                await returned(did, signedUp);
              } catch {
                // The grant is already stored. End it after this scope when no other session rides on it.
                return { ok: false, reason: "failed", stray: did };
              }
              const session = await adapter.createSession(userId, false, {
                did,
                userAgent: ctx.body.device ?? "",
                ipAddress: ctx.body.address ?? "",
              });
              return {
                ok: true,
                sessionToken: await signedToken(session.token, ctx.context.secret),
                expiresAt: session.expiresAt,
              };
            },
          );
          if (outcome.ok) return outcome;
          // A refused callback's grant (a mismatch, or one missing a required scope) ends only if no session of that
          // account rides on it. A narrow grant is a failed attempt, not evidence the other browsers are compromised.
          // Run after the sign-in's scope, which still held that account's lock.
          if ("stray" in outcome) {
            const stray = outcome.stray;
            const remaining = async () => {
              const owner = (await adapter.findAccountByKey({ providerId: PROVIDER_ID, accountId: stray }))?.userId;
              if (owner === undefined) return 0;
              return (await adapter.listSessions(owner, { onlyActiveSessions: true })).filter(
                (s) => (s as { did?: unknown }).did === stray,
              ).length;
            };
            // A failure here leaves a grant with no session; the next sign-in for that account replaces it.
            // ast-grep-ignore: no-silent-catch
            await grant
              .endIfLast(stray, remaining, ctx.request?.signal ?? AbortSignal.timeout(15_000))
              .catch(() => undefined);
          }
          return { ok: false, reason: outcome.reason };
        },
      ),

      /**
       * Ends the caller's session only. The grant it rides on ends with the account's last session, since deleting the
       * token set would end every other session of the account (migration 0006). The grant is settled before the
       * session row goes: if ending it fails the session stays and the caller gets `failed`, so web's retry still
       * reaches this endpoint.
       */
      atprotoSignOut: createAuthEndpoint.serverOnly(
        { method: "POST", use: [sessionMiddleware] },
        async (ctx): Promise<SignOutResult> => {
          const { session } = ctx.context.session;
          const stored = (session as { did?: unknown }).did;
          const did = typeof stored === "string" ? parseDid(stored) : null;
          const adapter = ctx.context.internalAdapter;
          if (did !== null) {
            // The account's other live sessions: Better Auth's `listSessions` returns expired rows unless
            // `onlyActiveSessions` is set. This session is left out of the count.
            const others = async () =>
              (await adapter.listSessions(session.userId, { onlyActiveSessions: true })).filter(
                (s) => (s as { did?: unknown }).did === did && s.token !== session.token,
              ).length;
            try {
              // The row goes under the account's lock, after the count, so a concurrent sign-out counts it.
              await grant.endIfLast(did, others, ctx.request?.signal ?? AbortSignal.timeout(15_000), () =>
                adapter.deleteSession(session.token),
              );
            } catch {
              return { ok: false, reason: "failed" };
            }
            return { ok: true };
          }
          await adapter.deleteSession(session.token);
          return { ok: true };
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
