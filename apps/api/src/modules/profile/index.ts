// The caller's own profile: read it, and edit its display name and description. Each route asks the authorizer before it acts.
// Anyone's public profile record, which needs no session and no decision.
import { Elysia } from "elysia";
import { authz } from "../../server/authz.ts";
import { type Authorizer, ownProfile, principalOf } from "../../domains/authz/index.ts";
import type { Did } from "../../domains/identity/index.ts";
import { cardVisibility } from "../../domains/profile/visibility.ts";
import { DISCOVERABILITY_OFF, searchPresence } from "../../domains/profile/discoverability.ts";
import type { DiscoverabilityPort } from "../discoverability/service.ts";
import { ALWAYS, fieldProblem, problem, UNTRUSTED_ORIGIN } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { SessionsPort } from "../session/service.ts";
import {
  ActorParam,
  PreviewQuery,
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
import type { AudiencePagesPort, MembersPort, PrivatePagesPort, ProfilesPort, PublicProfilesPort } from "./service.ts";
import { isAudience } from "../../domains/profile/audience.ts";
import type { GraphPort } from "../graph/service.ts";
import type { PublicCard } from "../../domains/profile/public-page.ts";

export type ProfileDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly profiles: ProfilesPort;
  readonly publicProfiles: PublicProfilesPort;
  /** The private cards in a member's personal space, read with their own grant. */
  readonly privatePages: PrivatePagesPort;
  /** The member's Search and AI choices, for whether the public page may be indexed. */
  readonly discoverability: Pick<DiscoverabilityPort, "get">;
  readonly authorizer: Authorizer;
  readonly members: MembersPort;
  readonly audiencePages: AudiencePagesPort;
  /**
   * Whether the owner blocked the viewer (read from the owner's private space with the owner's grant), and the viewer's
   * own side of a follow or friendship, which a follower or friend page also asks for.
   */
  readonly graph: Pick<GraphPort, "safety" | "side" | "sync">;
};

export function profileRoutes({
  sessions,
  profiles,
  publicProfiles,
  privatePages,
  discoverability,
  authorizer,
  members,
  audiencePages,
  graph,
}: ProfileDeps) {
  /**
   * An audience page as `viewer` reads it. The space host decides first; for followers and friends the viewer's own
   * record must also say accepted, so a request still waiting, or a friendship the viewer ended, shows nothing even
   * before the owner's side has caught up.
   */
  const audienceRead = async (viewer: Did, owner: Did, audience: "followers" | "friends" | "chosen") => {
    if (audience !== "chosen") {
      const kind = audience === "followers" ? "follow" : "friend";
      let side = await graph.side(viewer, owner, kind);
      // Still waiting on the viewer's side: the owner's answer may be in the viewer's inbox already.
      if (side.ok && side.value === "pending") {
        await graph.sync(viewer, owner);
        side = await graph.side(viewer, owner, kind);
      }
      if (!side.ok) return { ok: false as const, reason: "unavailable" as const };
      if (side.value !== "accepted") return { ok: false as const, reason: "forbidden" as const };
    }
    return audiencePages.read(viewer, owner, audience);
  };
  return new Elysia({ name: "profile" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/profile",
      {
        authz: { resource: "profile", action: "read" },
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
      async ({ session, status }) => {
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
        authz: { resource: "profile", action: "update" },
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
      async ({ session, body, status }) => {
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
        // The profile record and public cards are public on the network; anyone may call. Who sees the page and its
        // private cards is decided in the handler, per caller, by the authorizer.
        public: true,
        params: ActorParam,
        query: PreviewQuery,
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
            "`cards` are the cards on sh.unset.actor.page/self in page order, then, for a signed-in caller, the private " +
            "cards in the member's personal space the authorizer lets them see. A page whose visibility keeps it from " +
            "the caller answers its profile with no cards and `restricted`. Cards come " +
            "by `kind`; a kind this version does not know, or a card with nothing to show, is omitted. " +
            "Each carries its grid `layout` when the page gives one; the reader places a " +
            "card without one, or one that overlaps another, in the next free full-width row. A member with a page and no profile record " +
            "has no name or description. A member with neither record has their handle and no cards; an unknown actor, or an account with neither record that never signed in or opened chat, is not_found. A lookup that could not finish is pds_unreachable. " +
            "`search` says whether the page may be indexed and carries the member's search title and description " +
            "(app data, `GET /me/discoverability`); only a public page whose member opted in has either.",
          tags: ["profile"],
        },
      },
      async ({ params, query, request, status }) => {
        const result = await publicProfiles.read(params.actor);
        if (result.ok) {
          const { profile, visibility } = result;
          const owner = profile.did as Did;
          // A choice that cannot be read is no choice: the page stays out of search, and still shows.
          const choices =
            visibility === "public"
              ? await discoverability.get(owner).catch(() => DISCOVERABILITY_OFF)
              : DISCOVERABILITY_OFF;
          const search = searchPresence(visibility, choices);
          const shown = {
            did: profile.did,
            handle: profile.handle,
            ...(profile.displayName === undefined ? {} : { displayName: profile.displayName }),
            ...(profile.description === undefined ? {} : { description: profile.description }),
            ...(profile.avatar === undefined ? {} : { avatar: profile.avatar }),
            search: { ...search },
          };
          const viewer = await sessions.current(request.headers);
          const isOwner = viewer?.did === owner;
          const principal = principalOf(viewer === null ? null : { did: viewer.did });
          // The owner's "Preview as": what that audience reads, worked out here by the same rule the publishing and
          // the space hosts follow, so the preview cannot show more than they would.
          if (isOwner && query.as !== undefined && query.as !== "me") {
            const as = query.as;
            if (visibility !== "public" && visibility !== as) return { ...shown, cards: [], restricted: true as const };
            if (as === "public") return { ...shown, cards: [...result.cards] };
            const extra = await privatePages.read(owner, (ref) => cardVisibility(visibility, ref.visibility) === as);
            if (!extra.ok) return status(503, problem(503, "pds_unreachable"));
            return { ...shown, cards: [...(visibility === "public" ? result.cards : []), ...extra.cards] };
          }
          // Someone the owner blocked sees what a visitor sees. Blocks that cannot be read count as a block.
          if (viewer !== null && !isOwner) {
            const read = await graph.safety(owner, viewer.did as Did).catch(() => null);
            if (read?.ok !== true || read.value.blocked)
              return visibility === "public"
                ? { ...shown, cards: [...result.cards] }
                : { ...shown, cards: [], restricted: true as const };
          }
          // A page for followers, friends or the people chosen is read from that audience's space as the viewer: the
          // owner's space host admits them or not. The owner reads their own below.
          if (isAudience(visibility) && !isOwner) {
            if (viewer === null) return { ...shown, cards: [], restricted: true as const };
            const page = await audienceRead(viewer.did as Did, owner, visibility);
            if (page.ok) return { ...shown, cards: [...page.cards] };
            if (page.reason === "unavailable") return status(503, problem(503, "pds_unreachable"));
            return { ...shown, cards: [], restricted: true as const };
          }
          // Another page that is not public is the authorizer's to show; an unavailable decision shows nothing.
          if (visibility !== "public" && !isOwner) {
            const decision = await authorizer.may(principal, "read", ownProfile(owner));
            if (decision === "unavailable") return status(503, problem(503, "authorization_unavailable"));
            if (decision === "deny") return { ...shown, cards: [], restricted: true as const };
          }
          // A visitor never sees a private card, so their read stays on the public records alone.
          if (viewer === null) return { ...shown, cards: [...result.cards] };
          const members = isOwner || (await authorizer.may(principal, "read_signed_in", ownProfile(owner))) === "allow";
          // A public page's cards for followers, friends or the people chosen, read from those spaces as the viewer;
          // a space that does not admit them adds nothing. shortcut: three reads, side by side, on every signed-in visit; skip the
          // ones the owner holds no cards for once the page record says which audiences it uses.
          const audienceCards: PublicCard[] = [];
          if (visibility === "public" && !isOwner) {
            const pages = await Promise.all(
              (["followers", "friends", "chosen"] as const).map((audience) =>
                audienceRead(viewer.did as Did, owner, audience),
              ),
            );
            for (const page of pages) if (page.ok) audienceCards.push(...page.cards);
          }
          if (!members) return { ...shown, cards: [...result.cards, ...audienceCards] };
          // The owner sees every private card; a member, those marked for signed-in members within the page's level.
          const extra = await privatePages.read(
            owner,
            (ref) => isOwner || cardVisibility(visibility, ref.visibility) === "signed-in",
          );
          return { ...shown, cards: [...result.cards, ...audienceCards, ...(extra.ok ? extra.cards : [])] };
        }
        // A member who has not saved a profile or a page yet still has one: their handle, nothing else, and public.
        if (result.reason === "no_records") {
          if (await members.has(result.did)) {
            const choices = await discoverability.get(result.did).catch(() => DISCOVERABILITY_OFF);
            return {
              did: result.did,
              handle: result.handle,
              cards: [],
              search: { ...searchPresence("public", choices) },
            };
          }
          return status(404, problem(404, "not_found"));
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
