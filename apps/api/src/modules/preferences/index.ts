// The caller's preferences: who may follow them and send friend requests, who sees their follower count, and whether
// their follows and friendships also go public. Stored in their private space, where only they and the apps they
// allow read them; each route asks the authorizer about the caller's profile first.
import { Elysia } from "elysia";
import type { Authorizer } from "../../shared/authz/index.ts";
import { authz } from "../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import { unreachable } from "../../utils/unreachable.ts";
import type { SessionsPort } from "../session/contracts.ts";
import {
  BadBody,
  PreferencesBody,
  PreferencesConflict,
  PreferencesEditBody,
  PreferencesFailed,
  PreferencesNotNow,
  PreferencesRefused,
} from "./model.ts";
import type { PreferencesPort } from "./contracts.ts";

export type PreferencesDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly preferences: PreferencesPort;
  readonly authorizer: Authorizer;
};

export function plugin({ sessions, preferences, authorizer }: PreferencesDeps) {
  const responses = {
    200: PreferencesBody,
    401: PreferencesRefused[401],
    403: PreferencesRefused[403],
    502: PreferencesFailed,
    503: PreferencesRefused[503],
    ...ALWAYS,
  };
  return new Elysia({ name: "preferences" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/preferences",
      {
        authz: { resource: "profile", action: "read", whileInactive: "own account" },
        response: responses,
        detail: {
          summary: "The caller's preferences",
          description:
            "Read from the caller's `sh.unset.preferences/self` in their private space. No record, or no " +
            "field, means the lexicon's default: anyone may send a friend request, the " +
            "follower count is shown to the member alone, and follows and friendships stay private. " +
            "Search defaults are Web, instance language, Anytime and Moderate. Malformed present SafeSearch values read as Strict. " +
            "Source overrides start empty; native defaults plus enabled overrides minus disabled overrides determine sources. Disabled overrides take precedence. Search requests can override these defaults without saving them.",
          tags: ["preferences"],
        },
      },
      async ({ session, status }) => {
        const result = await preferences.get(session.did);
        if (result.ok) return result.preferences;
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .patch(
      "/me/preferences",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: PreferencesEditBody,
        response: { ...responses, 503: PreferencesNotNow, 400: BadBody, 409: PreferencesConflict },
        detail: {
          summary: "Change the caller's preferences",
          description:
            "Sets the preferences given and keeps the rest, including what this version does not manage. `reset` takes the " +
            "caller's own choice away, so the default applies again. `was` is what the caller was shown for those: a " +
            "choice made since then stays, and the answer is conflict. Too many large edits at once is `busy`. Answers " +
            "every normalized preference. Search settings share the private preference record; no search history is stored.",
          tags: ["preferences"],
        },
      },
      async ({ session, body, status }) => {
        const result = await preferences.edit(session.did, body);
        if (result.ok) return result.preferences;
        if (result.reason === "invalid_request") return status(422, problem(422, "invalid_request"));
        if (result.reason === "conflict") return status(409, problem(409, "conflict"));
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    );
}
