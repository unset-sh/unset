import { inReadTime, READ_MS } from "../../shared/change-time.ts";
import { audienceIncludes } from "@unset-sh/authz/visibility";
import { placedAlone, presentCards, uniqueCards } from "../../shared/documents/public-page.ts";
// The caller's own profile: read it, and edit its display name and description. Each route asks the authorizer before it acts.
// Anyone's public profile record, which needs no session and no decision.
import { Elysia } from "elysia";
import { authz } from "../../shared/http/route-guards.ts";
import type { Authorizer } from "../../shared/authz/index.ts";
import type { CardRepo, SpaceCardRepo } from "../../shared/documents/card-repo.ts";
import type { Did } from "../../shared/identity/index.ts";
import { type LastLooks, levelHeld } from "../../shared/documents/narrowing.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../shared/documents/visibility.ts";
import { DISCOVERABILITY_OFF, searchPresence } from "./discoverability/discoverability.ts";
import type { DiscoverabilityPort } from "./discoverability/contracts.ts";
import type { PublicPages } from "../../shared/authz/public-page.ts";
import { addressIn, createVisibleCards } from "./visible-cards.ts";
import { OPEN_SCREEN, saveScreened, type TextScreen, type Where } from "../../shared/text-safety/screen.ts";
import { PROFILE_COLLECTION } from "../../shared/records/profile.ts";
import { ALWAYS, fieldProblem, problem, UNTRUSTED_ORIGIN } from "../../shared/http/problem.ts";
import { unreachable } from "../../utils/unreachable.ts";
import { within } from "../../utils/within.ts";
import type { SessionsPort } from "../session/contracts.ts";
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
import type {
  AudiencePagesPort,
  MembersPort,
  PrivatePagesPort,
  ProfilesPort,
  PublicProfilesPort,
} from "./contracts.ts";
import type { GraphPort } from "../graph/contracts.ts";
import type { TrustPort } from "../account/trust/contracts.ts";

export type ProfileDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly profiles: ProfilesPort;
  readonly publicProfiles: PublicProfilesPort;
  /** The private cards in a member's personal space, read with their own grant. */
  readonly privatePages: PrivatePagesPort;
  /** The caller's own cards where they are kept, in their repo and in that space. */
  readonly cards: CardRepo;
  readonly privateCards: SpaceCardRepo;
  readonly narrowings: LastLooks;
  /** The member's Search and AI choices, for whether the public page may be indexed. */
  readonly discoverability: Pick<DiscoverabilityPort, "get">;
  readonly authorizer: Authorizer;
  readonly publicPages: Pick<PublicPages, "mayOpen" | "mayRead" | "readsAs">;
  readonly members: MembersPort;
  readonly audiencePages: AudiencePagesPort;
  /**
   * Whether the owner blocked the viewer (read from the owner's private space with the owner's grant), and the viewer's
   * own side of a follow or friendship, which a follower or friend page also asks for.
   */
  readonly graph: Pick<GraphPort, "blocked" | "side" | "sync" | "access">;
  readonly trust: Pick<TrustPort, "newcomer">;
  /** The automatic text checks on the name and description an edit writes (shared/text-safety). Left out, nothing is checked. */
  readonly textScreens?: (where: Where) => TextScreen;
  /** VIEWER_PATIENCE_MS unless a test is in a hurry. */
  readonly viewerPatienceMs?: number;
  /** READ_MS unless a test is in a hurry. */
  readonly readMs?: number;
};

/**
 * How long after the request began a public page still waits for what a signed-in reader may see beyond a visitor,
 * however often it is read again: as long as one call to a data server may take. The rest, which a visitor waits for
 * too, and web's own 8 s (its extras.ts) then have to fit in web's 30 s for a page.
 */
const VIEWER_PATIENCE_MS = 15_000;

export function plugin({
  sessions,
  profiles,
  publicProfiles,
  privatePages,
  cards,
  privateCards,
  narrowings,
  discoverability,
  authorizer,
  publicPages,
  members,
  audiencePages,
  graph,
  trust,
  textScreens = () => OPEN_SCREEN,
  viewerPatienceMs = VIEWER_PATIENCE_MS,
  readMs = READ_MS,
}: ProfileDeps) {
  const visible = createVisibleCards({
    cards,
    privateCards,
    privatePages,
    authorizer,
    publicPages,
    audiencePages,
    graph,
    narrowings,
  });
  return new Elysia({ name: "profile" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/profile",
      {
        authz: { resource: "profile", action: "read", whileInactive: "own page" },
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
            "only when it resolves back to the DID. `session_ended`: the AT Protocol grant is gone; this " +
            "browser stays signed in, and the member reconnects.",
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
            "back with a compare-and-swap. `cid` is the version the edit was chosen over: a record changed since " +
            "answers `conflict` and writes nothing, unless it already holds the choice. " +
            "Every other field is kept. `avatar` names a picture draft (`POST /me/images`) to show as the avatar in " +
            "every frame, sent to the caller's PDS first, or null to go back to the generated avatar. Only the " +
            "fields the body names are judged; a stored field another app broke is kept as it is. " +
            "A text with an address on the known-abuse list is `content_refused`, with no field (shared/text-safety).",
          tags: ["profile"],
        },
      },
      async ({ session, body: { cid, ...edit }, status }) => {
        const { avatar: _avatar, ...texts } = edit;
        const result = await saveScreened(
          textScreens({ author: session.did, repo: session.did }),
          { collection: PROFILE_COLLECTION, rkey: "self", record: texts },
          () => profiles.edit(session.did, edit, cid),
          (saved) => (saved.ok ? saved.profile.cid : ""),
        );
        if (result === "refused") return status(400, problem(400, "content_refused"));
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
            "from that account's PDS with no session. `handle` is one that verifies both ways, `handle.invalid` when it " +
            "does not, and absent when it could not be checked. " +
            "`cards` are the cards on sh.unset.actor.page/self in page order, then, for a signed-in caller, the private " +
            "cards in the member's personal space the authorizer lets them see. A page whose visibility keeps it from " +
            "the caller answers its profile with no cards and `restricted`. Cards come " +
            "by `kind`; a kind this version does not know, or a card with nothing to show, is omitted. " +
            "The owner's carry the grid `layout` the page gives them; a card without one, or one that overlaps another, " +
            "goes in the next free full-width row. Everyone else's carry the places these cards take without the ones kept from the caller. A member with a page and no profile record " +
            "has no name or description. A member with neither record has their handle and no cards; an unknown actor, or an account with neither record that never signed in or opened chat, is not_found. A lookup that could not finish is pds_unreachable. " +
            "`search` says whether the page may be indexed and carries the member's search title and description " +
            "(app data, `GET /me/discoverability`); only a public page whose member opted in has either. " +
            "A page or card the member closes for the caller meanwhile is not in the answer; when that cannot be told, or " +
            "the page changed twice, it is pds_unreachable. " +
            "`style` is their page's look, else their earlier `sh.unset.actor.style/self` (index first, then their PDS), given whatever the " +
            "page's visibility; one that cannot be read is the default look and never fails the page.",
          tags: ["profile"],
        },
      },
      async ({ params, query, request, status }) =>
        inReadTime(
          async () => {
            const patienceEnds = performance.now() + viewerPatienceMs;
            const viewer = await sessions.current(request.headers);
            // A preview is an outsider's read, so what is hidden from them is hidden in it.
            const previewing = query.as !== undefined && query.as !== "me";
            const read = () => publicProfiles.read(params.actor, previewing ? undefined : viewer?.did);
            let result = await read();
            // Read once more when fewer people may see the page by the time the answer is ready.
            for (let again = true; result.ok; again = false) {
              const { profile, visibility, held } = result;
              const owner = profile.did as Did;
              const newcomer = trust.newcomer(owner);
              // A choice that cannot be read is no choice: the page stays out of search, and still shows.
              const choices =
                visibility === "public" && result.noPage !== true
                  ? await discoverability.get(owner).catch(() => DISCOVERABILITY_OFF)
                  : DISCOVERABILITY_OFF;
              const search = searchPresence(visibility, choices);
              const shown = {
                did: profile.did,
                ...(profile.handle === undefined ? {} : { handle: profile.handle }),
                ...(profile.lastHandle === undefined ? {} : { lastHandle: profile.lastHandle }),
                ...(profile.displayName === undefined ? {} : { displayName: profile.displayName }),
                ...(profile.description === undefined ? {} : { description: profile.description }),
                ...(profile.avatar === undefined ? {} : { avatar: profile.avatar }),
                search: { ...search },
                style: result.style,
                ...((await newcomer) ? { newMember: true as const } : {}),
              };
              const isOwner = viewer?.did === owner;
              // The owner's "Preview as": what that audience reads, worked out here by the same rule the publishing and
              // the space hosts follow, so the preview cannot show more than they would.
              if (isOwner && query.as !== undefined && query.as !== "me") {
                const as = query.as;
                if (result.noPage === true || !audienceIncludes(as, visibility))
                  return { ...shown, cards: [], restricted: true as const };
                if (as === "public" || result.noLevel === true)
                  return {
                    ...shown,
                    cards: presentCards(placedAlone(result.cards), result.cards),
                  };
                const extra = await privatePages.read(owner, (ref) =>
                  audienceIncludes(as, levelHeld(visibility, ref, held)),
                );
                if (!extra.ok) return status(503, problem(503, "pds_unreachable"));
                return {
                  ...shown,
                  cards: presentCards(
                    placedAlone(uniqueCards([...(visibility === "public" ? result.cards : []), ...extra.cards])),
                    result.cards,
                  ),
                };
              }
              const seeing = visible.seen(viewer === null ? null : viewer.did, owner, result);
              // A server that does not answer leaves a reader with what a visitor sees, never with less.
              const seen =
                visibility === "public" && viewer !== null && !isOwner
                  ? ((await within(seeing, Math.max(0, patienceEnds - performance.now()), null)) ??
                    (await visible.seen(null, owner, result)))
                  : await seeing;
              if (!seen.ok) return status(503, problem(503, seen.reason));
              const unpublished = result.noPage === true || visibility === "only-me" || visibility === "owner-only";
              const address = seen.restricted
                ? undefined
                : addressIn(owner, visibility, `at://${owner}/${PAGE_COLLECTION}/${MAIN_PAGE}`);
              const answer = {
                ...shown,
                ...(address === undefined ? {} : { address }),
                cards: presentCards(isOwner ? seen.cards : placedAlone(seen.cards), seen.open ?? result.cards),
                ...(seen.restricted ? { restricted: true as const } : {}),
                // A page kept from this reader is never offered to search, whatever its record says.
                ...(seen.restricted ? { search: { ...searchPresence("only-me", DISCOVERABILITY_OFF) } } : {}),
                ...(unpublished ? { unpublished: true as const } : {}),
                ...(isOwner && seen.leftOut !== undefined ? { leftOut: seen.leftOut } : {}),
              };
              if (isOwner || seen.restricted) return answer;
              const narrowed = await visible.narrowedSince(owner, result, seen.reader);
              if (narrowed === "no") return answer;
              if (narrowed === "unavailable" || !again) return status(503, problem(503, "pds_unreachable"));
              result = await read();
            }
            // A member who has not saved a profile or a page yet still has one: their handle, private for now, unlisted.
            if (result.reason === "no_records") {
              if (await members.has(result.did)) {
                return {
                  did: result.did,
                  ...(result.handle === undefined ? {} : { handle: result.handle }),
                  ...(result.lastHandle === undefined ? {} : { lastHandle: result.lastHandle }),
                  cards: [],
                  ...(viewer?.did === result.did ? {} : { restricted: true as const }),
                  unpublished: true as const,
                  ...((await trust.newcomer(result.did)) ? { newMember: true as const } : {}),
                  search: { ...searchPresence("only-me", DISCOVERABILITY_OFF) },
                  style: result.style,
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
          () => status(503, problem(503, "pds_unreachable")),
          readMs,
        ),
    );
}
