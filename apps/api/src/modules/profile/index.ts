// The caller's own profile: read it, and edit its display name and description. Each route asks the authorizer before it acts.
// Anyone's public profile record, which needs no session and no decision.
import { Elysia } from "elysia";
import { type Authorizer, ownProfile, principalOf } from "../../domains/access/index.ts";
import { ALWAYS, fieldProblem, problem, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { SessionsPort } from "../session/service.ts";
import {
  ActorParam,
  EditRefused,
  ProfileBody,
  PublicProfileBody,
  ProfileEditBody,
  ProfileRefused,
  PublicMissing,
  PublicUnavailable,
  ReadFailed,
  WriteConflict,
  WriteFailed,
} from "./model.ts";
import type { ProfilesPort, PublicProfilesPort } from "./service.ts";

export type ProfileDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly profiles: ProfilesPort;
  readonly publicProfiles: PublicProfilesPort;
  readonly authorizer: Authorizer;
};

/** What each route needs before it runs (src/server/internal-api.ts `ROUTE_ACCESS`). */
export const PROFILE_ACCESS = {
  "GET /me/profile": { resource: "profile", action: "read" },
  "PATCH /me/profile": { resource: "profile", action: "update" },
  // The record is public on the network. Unsigned callers read it. The visibility setting is advisory for now,
  // so this route intentionally does not check it.
  "GET /users/:actor/profile": "public",
} as const;

export function profileRoutes({ sessions, profiles, publicProfiles, authorizer }: ProfileDeps) {
  return new Elysia({ name: "profile" })
    .get(
      "/me/profile",
      {
        response: {
          200: ProfileBody,
          401: ProfileRefused[401],
          403: ProfileRefused[403],
          502: ReadFailed,
          503: ProfileRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's profile: DID, verified handle and display name",
          description:
            "The session comes from Better Auth's `auth.api.getSession`; the profile is the caller's own " +
            "`sh.unset.actor.profile/self` record, read from their PDS over their OAuth session. The handle is present " +
            "only when it resolves back to the DID. `session_ended`: the AT Protocol grant is gone, and every " +
            "session on it with it.",
          tags: ["profile"],
        },
      },
      async ({ request, status }) => {
        const session = await sessions.current(request.headers);
        if (session === null) return status(401, problem(401, "no_session"));
        const decision = await authorizer.may(principalOf(session), "read", ownProfile(session.did));
        if (decision === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        if (decision === "deny") return status(403, problem(403, "forbidden"));
        const result = await profiles.get(session.did);
        if (result.ok) return result.profile;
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
            // A new failure reason is `never` only once it has a case above, so it fails the type check until then.
            return unreachable(reason);
        }
      },
    )
    .patch(
      "/me/profile",
      {
        parse: "json",
        body: ProfileEditBody,
        response: {
          200: ProfileBody,
          401: ProfileRefused[401],
          403: ProfileRefused[403],
          409: WriteConflict,
          502: WriteFailed,
          503: ProfileRefused[503],
          ...ALWAYS,
          // After ALWAYS, so a named field refusal stays with the shared `invalid_request`.
          400: EditRefused,
        },
        detail: {
          summary: "Edit the caller's display name, description and avatar; an empty name or description removes it",
          description:
            "Reads the caller's `sh.unset.actor.profile/self`, changes only the fields the body names and writes it " +
            "back with a " +
            "compare-and-swap on the CID it read: a change made in between answers `conflict` and writes nothing. " +
            "Every other field is kept. `avatar` names a picture draft (`POST /me/images`) to show as the avatar in " +
            "every frame, sent to the caller's PDS first, or null to go back to the generated avatar. `record_invalid`: the stored record breaks the lexicon, so it is not " +
            "written back under the caller's name.",
          tags: ["profile"],
        },
      },
      async ({ request, body, status }) => {
        const session = await sessions.current(request.headers);
        if (session === null) return status(401, problem(401, "no_session"));
        const decision = await authorizer.may(principalOf(session), "update", ownProfile(session.did));
        if (decision === "unavailable") return status(503, problem(503, "authorization_unavailable"));
        if (decision === "deny") return status(403, problem(403, "forbidden"));
        const result = await profiles.edit(session.did, body);
        if (result.ok) return result.profile;
        if (result.reason === "field_refused") return status(400, fieldProblem(400, result.code, result.field));
        if (result.reason === "avatar_refused") {
          return result.code === "drafts_unavailable"
            ? status(503, problem(503, result.code))
            : status(400, fieldProblem(400, result.code, "avatar"));
        }
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "conflict":
            return status(409, problem(409, reason));
          case "record_invalid":
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .get(
      "/users/:actor/profile",
      {
        params: ActorParam,
        response: {
          200: PublicProfileBody,
          403: UNTRUSTED_ORIGIN,
          404: PublicMissing,
          502: ReadFailed,
          503: PublicUnavailable,
          ...ALWAYS,
        },
        detail: {
          summary: "A public profile by DID or handle",
          description:
            "Resolves the path with the AT Protocol identity resolver, then reads sh.unset.actor.profile/self " +
            "from that account's PDS with no session. `handle` is the resolver's value, including handle.invalid. " +
            "`cards` are the cards on sh.unset.actor.page/self, whatever the page's saved visibility, in page order and " +
            "by `kind`; a kind this version does not know, or a card with nothing to show, is omitted. " +
            "Each carries its grid `layout` when the page gives one; the reader places a " +
            "card without one, or one that overlaps another, in the next free full-width row. A member with a page and no profile record " +
            "has no name or description. An unknown actor, or one with neither record, is not_found. A lookup that could not finish is pds_unreachable.",
          tags: ["profile"],
        },
      },
      async ({ params, status }) => {
        const result = await publicProfiles.read(params.actor);
        if (result.ok) {
          return {
            did: result.profile.did,
            handle: result.profile.handle,
            ...(result.profile.displayName === undefined ? {} : { displayName: result.profile.displayName }),
            ...(result.profile.description === undefined ? {} : { description: result.profile.description }),
            ...(result.profile.avatar === undefined ? {} : { avatar: result.profile.avatar }),
            cards: [...result.cards],
          };
        }
        const { reason } = result;
        switch (reason) {
          case "not_found":
            return status(404, problem(404, reason));
          case "unavailable":
            return status(503, problem(503, "pds_unreachable"));
          case "failed":
            return status(502, problem(502, reason));
          default:
            return unreachable(reason);
        }
      },
    );
}
