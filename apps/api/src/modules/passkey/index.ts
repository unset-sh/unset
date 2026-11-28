// The caller's own passkeys and security keys: list, add, rename and remove them (Alex, 2026-11-26). Each route asks
// the authorizer before it acts (agent-kit org-0018, org-0022); Better Auth's passkey plugin then does the WebAuthn and
// keeps the rows (src/adapters/auth/passkeys.ts).
import { Elysia, t } from "elysia";
import { type Authorizer, ownAccount, principalOf } from "../../domains/access/index.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { ProfilesPort } from "../profile/service.ts";
import type { SessionsPort } from "../session/service.ts";
import {
  AddRefused,
  AnswerRefused,
  NotFound,
  PasskeyBody,
  PasskeyId,
  PasskeyList,
  PasskeyRefused,
  PasskeyRename,
  RegistrationAnswer,
  RegistrationStarted,
} from "./model.ts";
import type { PasskeySummary, PasskeysPort } from "./service.ts";

export type PasskeyDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly passkeys: PasskeysPort;
  /** For the handle the member's authenticator labels the passkey with. */
  readonly profiles: Pick<ProfilesPort, "get">;
  readonly authorizer: Authorizer;
};

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const PASSKEY_ACCESS = {
  "GET /me/passkeys": { resource: "account", action: "manage_security" },
  "POST /me/passkey-registrations": { resource: "account", action: "manage_security" },
  "POST /me/passkeys": { resource: "account", action: "manage_security" },
  "PATCH /me/passkeys/:id": { resource: "account", action: "manage_security" },
  "DELETE /me/passkeys/:id": { resource: "account", action: "manage_security" },
} as const;

const body = (p: PasskeySummary) => ({ ...p, createdAt: p.createdAt.toISOString() });

export function passkeyRoutes({ sessions, passkeys, profiles, authorizer }: PasskeyDeps) {
  /** The caller's session, once the authorizer lets them manage their account's security; else why not. */
  async function allowed(headers: Headers) {
    const session = await sessions.current(headers);
    if (session === null) return "no_session";
    const decision = await authorizer.may(principalOf(session), "manage_security", ownAccount(session.did));
    if (decision === "unavailable") return "authorization_unavailable";
    if (decision === "deny") return "forbidden";
    return session;
  }

  return new Elysia({ name: "passkey" })
    .get(
      "/me/passkeys",
      {
        response: {
          200: PasskeyList,
          401: PasskeyRefused[401],
          403: PasskeyRefused[403],
          503: PasskeyRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's passkeys and security keys",
          description:
            "Wraps the passkey plugin's `auth.api.listPasskeys`. Each one's public key and credential id stay in " +
            "backend; `provider` is the authenticator's maker when its model is known.",
          tags: ["passkey"],
        },
      },
      async ({ request, status }) => {
        const caller = await allowed(request.headers);
        if (caller === "no_session") return status(401, problem(401, caller));
        if (caller === "forbidden") return status(403, problem(403, caller));
        if (caller === "authorization_unavailable") return status(503, problem(503, caller));
        const result = await passkeys.list(request.headers);
        if (!result.ok) return status(401, problem(401, result.reason));
        return { data: result.passkeys.map(body) };
      },
    )
    .post(
      "/me/passkey-registrations",
      {
        response: {
          201: RegistrationStarted,
          401: AddRefused[401],
          403: AddRefused[403],
          503: AddRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Start adding a passkey or security key",
          description:
            "Wraps the passkey plugin's `auth.api.generatePasskeyRegistrationOptions`. `options` go to the browser's " +
            "`navigator.credentials.create` as they are; `ceremony` binds its answer to this start, once, for five " +
            "minutes. Every passkey must verify its user. `sign_in_again`: the session started more than a day ago " +
            "(Better Auth's `freshAge`), so the member signs in again first.",
          tags: ["passkey"],
        },
      },
      async ({ request, status }) => {
        const caller = await allowed(request.headers);
        if (caller === "no_session") return status(401, problem(401, caller));
        if (caller === "forbidden") return status(403, problem(403, caller));
        if (caller === "authorization_unavailable") return status(503, problem(503, caller));
        // The member's authenticator shows this name for the account: their handle when it verifies, else their DID.
        // Never the placeholder email or the member's id, which the plugin would use without it.
        const profile = await profiles.get(caller.did);
        const userName = profile.ok ? (profile.profile.handle ?? caller.did) : caller.did;
        const result = await passkeys.startRegistration(request.headers, userName);
        if (result.ok) return status(201, result.registration);
        const { reason } = result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "sign_in_again":
            return status(403, problem(403, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .post(
      "/me/passkeys",
      {
        parse: "json",
        body: RegistrationAnswer,
        response: {
          201: PasskeyBody,
          401: AddRefused[401],
          403: AddRefused[403],
          503: AddRefused[503],
          ...ALWAYS,
          // After ALWAYS, so ceremony refusals stay with the shared `invalid_request`.
          400: AnswerRefused,
        },
        detail: {
          summary: "Finish adding a passkey or security key",
          description:
            "Wraps the passkey plugin's `auth.api.verifyPasskeyRegistration`, which checks the authenticator's answer " +
            "against the started registration, web's origin and its host, and that it verified its user. " +
            "`passkey_refused`: it did not.",
          tags: ["passkey"],
        },
      },
      async ({ request, body: answer, status }) => {
        const caller = await allowed(request.headers);
        if (caller === "no_session") return status(401, problem(401, caller));
        if (caller === "forbidden") return status(403, problem(403, caller));
        if (caller === "authorization_unavailable") return status(503, problem(503, caller));
        const result = await passkeys.finishRegistration(request.headers, answer);
        if (result.ok) return status(201, body(result.passkey));
        const { reason } = result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "sign_in_again":
            return status(403, problem(403, reason));
          case "ceremony_expired":
            return status(400, problem(400, reason));
          case "refused":
            return status(400, problem(400, "passkey_refused"));
          default:
            return unreachable(reason);
        }
      },
    )
    .patch(
      "/me/passkeys/:id",
      {
        parse: "json",
        params: PasskeyId,
        body: PasskeyRename,
        response: {
          200: PasskeyBody,
          404: NotFound,
          401: AddRefused[401],
          403: AddRefused[403],
          503: AddRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Rename one of the caller's passkeys",
          description:
            "Wraps the passkey plugin's `auth.api.updatePasskey`. `sign_in_again`: the session started more than a " +
            "day ago (Better Auth's `freshAge`), the same window as adding a passkey. Another member's passkey is " +
            "`not_found`, as one that does not exist.",
          tags: ["passkey"],
        },
      },
      async ({ request, params, body: { name }, status }) => {
        const caller = await allowed(request.headers);
        if (caller === "no_session") return status(401, problem(401, caller));
        if (caller === "forbidden") return status(403, problem(403, caller));
        if (caller === "authorization_unavailable") return status(503, problem(503, caller));
        const result = await passkeys.rename(request.headers, params.id, name);
        if (result.ok) return body(result.passkey);
        const { reason } = result;
        switch (reason) {
          case "sign_in_again":
            return status(403, problem(403, reason));
          case "not_found":
            return status(404, problem(404, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .delete(
      "/me/passkeys/:id",
      {
        params: PasskeyId,
        response: {
          204: t.Undefined(),
          404: NotFound,
          401: AddRefused[401],
          403: AddRefused[403],
          503: AddRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Remove one of the caller's passkeys",
          description:
            "Wraps the passkey plugin's `auth.api.deletePasskey`. `sign_in_again`: the session started more than a " +
            "day ago (Better Auth's `freshAge`), the same window as adding a passkey. Removing the last one is " +
            "allowed: the member then confirms a sensitive action by signing in again. Another member's passkey is " +
            "`not_found`.",
          tags: ["passkey"],
        },
      },
      async ({ request, params, status }) => {
        const caller = await allowed(request.headers);
        if (caller === "no_session") return status(401, problem(401, caller));
        if (caller === "forbidden") return status(403, problem(403, caller));
        if (caller === "authorization_unavailable") return status(503, problem(503, caller));
        const result = await passkeys.remove(request.headers, params.id);
        switch (result) {
          case "ok":
            return status(204, undefined);
          case "sign_in_again":
            return status(403, problem(403, result));
          case "not_found":
            return status(404, problem(404, result));
          default:
            return unreachable(result);
        }
      },
    );
}
