// The caller's own passkeys and security keys: list, add, rename and remove them, and assert one to step up the
// session before a chat ticket or a passkey change. Each route asks
// the authorizer before it acts; Better Auth's passkey plugin then does the WebAuthn and
// keeps the rows (src/libs/auth/passkeys.ts).
import { Elysia, t } from "elysia";
import { authz } from "../../../shared/http/route-guards.ts";
import type { Authorizer } from "../../../shared/authz/index.ts";
import { ALWAYS, problem } from "../../../shared/http/problem.ts";
import { NoBody } from "../../../shared/http/schema.ts";
import { unreachable } from "../../../utils/unreachable.ts";
import type { ProfilesPort } from "../../profile/contracts.ts";
import type { SessionsPort } from "../../session/contracts.ts";
import {
  AnswerRefused,
  AssertionAnswer,
  AssertRefused,
  ChangeRefused,
  NotFound,
  PasskeyBody,
  PasskeyId,
  PasskeyList,
  PasskeyRefused,
  PasskeyRename,
  RegistrationAnswer,
  RegistrationStarted,
} from "./model.ts";
import type { PasskeySummary, PasskeysPort } from "./contracts.ts";

export type PasskeyDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly passkeys: PasskeysPort;
  /** For the handle the member's authenticator labels the passkey with. */
  readonly profiles: Pick<ProfilesPort, "get">;
  readonly authorizer: Authorizer;
};

const body = (p: PasskeySummary) => ({ ...p, createdAt: p.createdAt.toISOString() });

export function plugin({ sessions, passkeys, profiles, authorizer }: PasskeyDeps) {
  /** The caller's session, once the authorizer lets them manage their account's security; else why not. */

  return new Elysia({ name: "passkey" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/passkeys",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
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
        const result = await passkeys.list(request.headers);
        if (!result.ok) return status(401, problem(401, result.reason));
        return { data: result.passkeys.map(body) };
      },
    )
    .post(
      "/me/passkey-registrations",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
        body: NoBody,
        response: {
          201: RegistrationStarted,
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Start adding a passkey or security key",
          description:
            "Wraps the passkey plugin's `auth.api.generatePasskeyRegistrationOptions`. `options` go to the browser's " +
            "`navigator.credentials.create` as they are; `ceremony` binds its answer to this start, once, for five " +
            "minutes. Every passkey must verify its user. A member who has a passkey or an authenticator app confirms " +
            "with one, or with a backup code, within five minutes, else `strong_confirmation_required`; one who has " +
            "only an email for codes confirms with a mailed code, else `passkey_required`. With no way to confirm it " +
            "needs a session signed in within ten minutes, else `sign_in_again`, as does any after a day (Better " +
            "Auth's `freshAge`).",
          tags: ["passkey"],
        },
      },
      async ({ session, request, status }) => {
        // The member's authenticator shows this name for the account: their handle when it verifies, else their DID.
        // Never the placeholder email or the member's id, which the plugin would use without it.
        const profile = await profiles.get(session.did);
        const userName = profile.ok ? (profile.profile.handle ?? session.did) : session.did;
        const result = await passkeys.startRegistration(request.headers, userName);
        if (result.ok) return status(201, result.registration);
        const { reason } = result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "sign_in_again":
          case "passkey_required":
          case "strong_confirmation_required":
            return status(403, problem(403, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .post(
      "/me/passkeys",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
        parse: "json",
        body: RegistrationAnswer,
        response: {
          201: PasskeyBody,
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          ...ALWAYS,
          // After ALWAYS, so ceremony refusals stay with the shared `invalid_request`.
          400: AnswerRefused,
        },
        detail: {
          summary: "Finish adding a passkey or security key",
          description:
            "Wraps the passkey plugin's `auth.api.verifyPasskeyRegistration`, which checks the authenticator's answer " +
            "against the started registration, web's origin and its host, and that it verified its user. " +
            "`passkey_refused`: it did not, or its attestation carries certificates, which registration does not ask " +
            "for. Whether the member may add one is checked again here, as on the start.",
          tags: ["passkey"],
        },
      },
      async ({ request, body: answer, status }) => {
        const result = await passkeys.finishRegistration(request.headers, answer);
        if (result.ok) return status(201, body(result.passkey));
        const { reason } = result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "sign_in_again":
          case "passkey_required":
          case "strong_confirmation_required":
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
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
        parse: "json",
        params: PasskeyId,
        body: PasskeyRename,
        response: {
          200: PasskeyBody,
          404: NotFound,
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Rename one of the caller's passkeys",
          description:
            "Wraps the passkey plugin's `auth.api.updatePasskey`. `sign_in_again`: the session started more than a " +
            "day ago (Better Auth's `freshAge`), the same window as adding a passkey. `passkey_required`: no " +
            "passkey assertion in the last five minutes (`POST /me/passkey-assertions`); a code confirmation does " +
            "not count, since a name is what the member trusts a passkey by. Another member's passkey is " +
            "`not_found`, as one that does not exist.",
          tags: ["passkey"],
        },
      },
      async ({ request, params, body: { name }, status }) => {
        const result = await passkeys.rename(request.headers, params.id, name);
        if (result.ok) return body(result.passkey);
        const { reason } = result;
        switch (reason) {
          case "sign_in_again":
          case "passkey_required":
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
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
        params: PasskeyId,
        response: {
          204: t.Undefined(),
          404: NotFound,
          401: ChangeRefused[401],
          403: ChangeRefused[403],
          503: ChangeRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Remove one of the caller's passkeys",
          description:
            "Wraps the passkey plugin's `auth.api.deletePasskey`. `sign_in_again`: the session started more than a " +
            "day ago (Better Auth's `freshAge`), the same window as adding a passkey. " +
            "`strong_confirmation_required`: as on adding one. Removing the last one is " +
            "allowed: the member then confirms a sensitive action by signing in again. Another member's passkey is " +
            "`not_found`.",
          tags: ["passkey"],
        },
      },
      async ({ request, params, status }) => {
        const result = await passkeys.remove(request.headers, params.id);
        switch (result) {
          case "ok":
            return status(204, undefined);
          case "sign_in_again":
          case "passkey_required":
          case "strong_confirmation_required":
            return status(403, problem(403, result));
          case "not_found":
            return status(404, problem(404, result));
          default:
            return unreachable(result);
        }
      },
    )
    .post(
      "/me/passkey-assertions/options",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
        body: NoBody,
        response: {
          201: RegistrationStarted,
          401: AssertRefused[401],
          403: AssertRefused[403],
          503: AssertRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Start asserting one of the caller's passkeys, to step up this session",
          description:
            "Wraps the passkey plugin's `auth.api.generatePasskeyAuthenticationOptions`. `options` go to the " +
            "browser's `navigator.credentials.get` as they are: they allow only the caller's own passkeys and " +
            "require user verification. `ceremony` binds the answer to this start, once, for five minutes. " +
            "`passkey_missing`: the member has no passkey.",
          tags: ["passkey"],
        },
      },
      async ({ request, status }) => {
        const result = await passkeys.startAssertion(request.headers);
        if (result.ok) return status(201, result.assertion);
        const { reason } = result;
        switch (reason) {
          case "no_session":
            return status(401, problem(401, reason));
          case "passkey_missing":
            return status(403, problem(403, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .post(
      "/me/passkey-assertions",
      {
        authz: { resource: "account", action: "manage_security", whileInactive: "own account" },
        parse: "json",
        body: AssertionAnswer,
        response: {
          204: t.Undefined(),
          401: PasskeyRefused[401],
          403: PasskeyRefused[403],
          503: PasskeyRefused[503],
          ...ALWAYS,
          // After ALWAYS, so ceremony refusals stay with the shared `invalid_request`.
          400: AnswerRefused,
        },
        detail: {
          summary: "Finish asserting a passkey: this session may open chat or change passkeys for five minutes",
          description:
            "Wraps the passkey plugin's `auth.api.verifyPasskeyAuthentication`, which checks the answer against " +
            "the started assertion, web's origin and host, user verification and the signature counter. It makes no " +
            "session: the assertion is kept against the caller's own session, server-side, and counts for no other " +
            "browser. `passkey_refused`: it did not verify, or the passkey is not the caller's. `ceremony_expired`: " +
            "the start was used already, ran out or never happened. `chatReset`, the chat door's one-time value " +
            'of a "Start setup again" hop: the assertion also counts, once and for a minute, for that hop\'s ' +
            "`reset` ticket (`POST /me/chat/tickets`), and for no other. `purpose`: what it is made for; deleting the " +
            "account takes only one made for `account_deletion`.",
          tags: ["passkey"],
        },
      },
      async ({ request, body: answer, status }) => {
        const result = await passkeys.finishAssertion(request.headers, answer);
        switch (result) {
          case "ok":
            return status(204, undefined);
          case "no_session":
            return status(401, problem(401, result));
          case "ceremony_expired":
            return status(400, problem(400, result));
          case "refused":
            return status(400, problem(400, "passkey_refused"));
          default:
            return unreachable(result);
        }
      },
    );
}
