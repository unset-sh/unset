// Communities are Atmosphere Groups on unset's group host (docs/protocol/community.md). The caller founds one for
// themselves: unset vouches for them to the host and keeps its grant on the new group.
import { inReadTime, READ_MS } from "../../shared/change-time.ts";
import { Elysia, t } from "elysia";
import { inChangeTime } from "../../shared/change-time.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import { type DraftPictures, readOwnedDocuments, saveOwnedDocuments } from "../../shared/documents/own-documents.ts";
import type { createPageLease } from "../../shared/documents/page-lease.ts";
import { OPEN_SCREEN, saveScreened, type TextScreen, type Where } from "../../shared/text-safety/screen.ts";
import { presentCards } from "../../shared/documents/public-page.ts";
import { IMAGE_COLLECTION } from "../../shared/documents/page-commit.ts";
import { parseImageRecord } from "../../shared/records/image.ts";
import {
  DocumentEditBody,
  namesEachCardOnce,
  OwnedDocumentsBody,
  savedBody,
  SavedDocumentsBody,
} from "../../shared/http/document-schema.ts";
import { type Did, type HandleVerdict, namesOf, parseDid } from "../../shared/identity/index.ts";
import { within } from "../../utils/within.ts";
import { authz, type AuthzDeps, isActiveMember } from "../../shared/http/route-guards.ts";
import { ALWAYS, Problem, problem } from "../../shared/http/problem.ts";
import { NoBody } from "../../shared/http/schema.ts";
import { activityEntries, activityPage } from "./activity.ts";
import { checkFounding } from "./founding.ts";
import {
  checkAnswers,
  JOIN_FORM_COLLECTION,
  JOIN_FORM_KEY,
  joinFormRecord,
  joinMessage,
  sameQuestions,
} from "./join-form.ts";
import type { TrustPort } from "../account/trust/contracts.ts";
import type { CommunityNotices } from "./notices.ts";
import type { TabName } from "./tabs.ts";

const BadTabBody = Problem(400, ["invalid_request"]);
const JoinFormRefused = { 400: Problem(400, ["invalid_request", "content_refused"]) } as const;
import {
  type CommunityDirectoryPort,
  type CommunityListPort,
  LISTED_ANSWER,
  LISTED_READ,
  type CommunityTabsPort,
  type FoundingPort,
  type JoinFormPort,
  type MemberFailure,
  type MembershipPort,
  type Standing,
  type TabStorePort,
} from "./contracts.ts";
import {
  CommunityBody,
  CommunityAvatarBody,
  CommunityAvatarRead,
  CommunityAvatarRefused,
  CommunityAvatarVersion,
  CommunityListBody,
  CommunityListRefused,
  CommunityParams,
  CommunityPersonParams,
  CommunityRefused,
  CommunitySettingsBody,
  FoundBody,
  JoinBody,
  JoinFormBody,
  JoinRefused,
  FoundedBody,
  HandleDomainBody,
  FoundRefused,
  MembersBody,
  MembersQuery,
  MyCommunitiesBody,
  MyCommunitiesRefused,
  PublicTabRefused,
  StandingBody,
  StandingRefused,
  TabSaveBusy,
  ActivityBody,
  ActivityQuery,
  TabBody,
  RoleTabParams,
  TabParams,
  TabPicturesBody,
} from "./model.ts";

export type CommunityDeps = AuthzDeps & {
  readonly found: FoundingPort;
  readonly communities: CommunityDirectoryPort;
  readonly listedCommunities: CommunityListPort;
  readonly membership: MembershipPort;
  /** A member's handle, checked both ways. Never throws. */
  readonly memberHandle: (did: Did) => Promise<HandleVerdict>;
  /** Those whose account its host does not serve now. */
  readonly inactiveAmong: (dids: readonly Did[]) => Promise<ReadonlySet<Did>>;
  readonly tabs: CommunityTabsPort;
  readonly tabStore: TabStorePort;
  /** One save of a tab, or of the avatar, at a time (shared/documents/page-lease.ts): each is built from what the last left. */
  readonly tabLease: Pick<ReturnType<typeof createPageLease>, "run" | "guard">;
  /** The caller's uploaded picture drafts (modules/image/upload.ts), which a tab save publishes as the group. */
  readonly images?: DraftPictures;
  readonly joinForms: JoinFormPort;
  readonly trust: Pick<TrustPort, "allow">;
  /** Unset's own accounts, which may found a community under a reserved name. Left out, none is. */
  readonly official?: (did: Did) => boolean;
  /**
   * The automatic text checks on what is written here: a new community's names, its tabs, its join form and the answers
   * to it (shared/text-safety). Left out, nothing is checked.
   */
  readonly textScreens?: (where: Where) => TextScreen;
  readonly notices?: CommunityNotices;
  /** READ_MS unless a test is in a hurry. */
  readonly readMs?: number;
};

const MEMBER_FAILURE_STATUS = {
  session_ended: 401,
  scope_missing: 403,
  forbidden: 403,
  not_found: 404,
  join_closed: 409,
  last_admin: 409,
  failed: 502,
  host_unreachable: 503,
} as const satisfies Record<MemberFailure, number>;

/** The answer for a member's call the group host refused, by the one status each failure has (as chat's `refusal`). */
function refuseMember<S extends (code: never, body: never) => unknown>(status: S, failure: MemberFailure) {
  const send = status as unknown as (code: number, body: unknown) => never;
  return send(MEMBER_FAILURE_STATUS[failure], problem(MEMBER_FAILURE_STATUS[failure], failure));
}

/** The answer when the tab to edit is of no community unset can name. */
const refuseTab = <S extends (code: never, body: never) => unknown>(
  status: S,
  failure: MemberFailure | "unavailable",
) => {
  if (failure !== "unavailable") return refuseMember(status, failure);
  return (status as unknown as (code: number, body: unknown) => never)(503, problem(503, "communities_unavailable"));
};

/** The turn a change to the community's about record takes, beside those of its tabs. */
const aboutTurn = (group: Did) => `${group} about`;

/** A tab store's failure, as the group host's. */
const memberFailureOf = (failure: StoreFailure): MemberFailure =>
  failure === "pds_unreachable" ? "host_unreachable" : failure;

const memberRefusals = {
  ...ALWAYS,
  401: StandingRefused[401],
  403: StandingRefused[403],
  404: StandingRefused[404],
  409: StandingRefused[409],
  502: StandingRefused[502],
  503: StandingRefused[503],
};

/** How long a list waits for all of its names together: anyone can put a slow host behind theirs. */
const NAME_PATIENCE_MS = 2_000;

/**
 * Acting in a community takes what saving one's own page does, and the community's host decides the rest. Leaving one
 * takes a session alone.
 */
const OWN_WRITES = { resource: "profile", action: "update" } as const;

export function plugin({
  sessions,
  authorizer,
  found,
  communities,
  listedCommunities,
  membership,
  memberHandle,
  inactiveAmong,
  tabs,
  tabStore,
  tabLease,
  images,
  joinForms,
  trust,
  official,
  textScreens = () => OPEN_SCREEN,
  notices,
  readMs = READ_MS,
}: CommunityDeps) {
  /** The group `actor` names, by unset's own view of the host: its DID, or the problem to answer. */
  const groupOf = async (actor: string) => {
    if (communities === undefined || membership === undefined)
      return { ok: false as const, failure: "unavailable" as const };
    const read = await communities(actor);
    if (read.ok) return { ok: true as const, did: read.community.did, handle: read.community.handle, membership };
    const failure: MemberFailure = read.reason === "not_found" ? "not_found" : "host_unreachable";
    return { ok: false as const, failure };
  };

  /**
   * The tab a request edits. `openFor` is the permission check, made again by each request: the group host gives the
   * store only to a member whose roles write there as the group.
   */
  const tabOf = async ({ actor, tab }: { readonly actor: string; readonly tab: TabName }) => {
    const group = await groupOf(actor);
    if (!group.ok) return group;
    if (tabStore === undefined) return { ok: false as const, failure: "unavailable" as const };
    return { ok: true as const, group: group.did, openFor: (member: Did) => tabStore(member, group.did, tab) };
  };

  /**
   * `people` with the names an answer may give each; one that cannot be checked in time has none. Someone whose account
   * is inactive is left out and nothing says so, to those who manage the community too: here they answer requests, and
   * one of someone away comes back with them.
   */
  const named = async <T extends { readonly did: Did }>(people: readonly T[]) => {
    const away = await inactiveAmong(people.map(({ did }) => did));
    return Promise.all(
      people
        .filter(({ did }) => !away.has(did))
        .map(async (person) => ({
          ...person,
          ...namesOf(await within(memberHandle(person.did), NAME_PATIENCE_MS, { status: "unavailable" })),
        })),
    );
  };

  /** A standing as the route answers it. */
  const standingBody = async (did: Did, { requests, tabs, ...standing }: Standing) => ({
    did,
    ...standing,
    tabs: [...tabs],
    ...(requests === undefined ? {} : { requests: await named(requests) }),
  });

  return new Elysia({ name: "communities" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/communities/handle-domain",
      {
        public: true,
        response: {
          ...ALWAYS,
          200: HandleDomainBody,
          503: Problem(503, ["host_unreachable", "communities_unavailable"]),
        },
        detail: {
          summary: "What follows a new community's name in its handle",
          description:
            "The group host's handle domain, such as `.c.unset.name`: a community named `riders` gets the handle " +
            "`riders.c.unset.name`. `host_unreachable` while the host cannot say.",
          tags: ["communities"],
        },
      },
      async ({ status }) => {
        if (found === undefined) return status(503, problem(503, "communities_unavailable"));
        const domain = await found.handleDomain();
        return domain === undefined ? status(503, problem(503, "host_unreachable")) : { domain };
      },
    )
    .get(
      "/communities",
      {
        public: true,
        response: { ...ALWAYS, 200: CommunityListBody, 503: CommunityListRefused[503] },
        detail: {
          summary: "Communities anyone can find",
          description:
            `Up to ${LISTED_ANSWER} of the newest communities on unset's group host whose about record is public, as ` +
            "GET /communities/:actor shows them to a stranger; members-only ones are left out. " +
            "`communities_unavailable` when no group host is configured; `host_unreachable` when the host answered none " +
            "of them; `failed` when unset's list cannot be read.",
          tags: ["communities"],
        },
      },
      async ({ status }) => {
        if (communities === undefined) return status(503, problem(503, "communities_unavailable"));
        const dids = await listedCommunities(LISTED_READ);
        const reads = await Promise.all(dids.map((did) => communities(did)));
        if (reads.length > 0 && reads.every((read) => !read.ok && read.reason === "unavailable"))
          return status(503, problem(503, "host_unreachable"));
        const data = reads.flatMap((read) => {
          if (!read.ok || read.community.about === undefined) return [];
          const { did, handle, about } = read.community;
          return [{ did, handle, ...about }];
        });
        return { data: data.slice(0, LISTED_ANSWER) };
      },
    )
    .get(
      "/communities/:actor",
      {
        // What the group host shows anyone who is not a member: its about record only while its meta space is public.
        public: true,
        params: CommunityParams,
        response: {
          ...ALWAYS,
          200: CommunityBody,
          404: CommunityRefused[404],
          503: CommunityRefused[503],
        },
        detail: {
          summary: "A community as anyone sees it",
          description:
            "The group on unset's group host that `actor`, its handle or DID, names, as a caller who is not a member " +
            "sees it: its name and description while its meta space is public, else only its DID and handle. " +
            "`not_found` for a handle or DID that is no group of this host by its own DID document, or one switched off; " +
            "`host_unreachable` also when that could not be looked up; " +
            "`communities_unavailable` when no group host is configured.",
          tags: ["communities"],
        },
      },
      async ({ params, status }) => {
        if (communities === undefined) return status(503, problem(503, "communities_unavailable"));
        const read = await communities(params.actor);
        if (read.ok) return read.community;
        return read.reason === "not_found"
          ? status(404, problem(404, "not_found"))
          : status(503, problem(503, "host_unreachable"));
      },
    )
    .post(
      "/communities",
      {
        authz: OWN_WRITES,
        parse: "json",
        body: FoundBody,
        response: {
          ...ALWAYS,
          201: FoundedBody,
          400: FoundRefused[400],
          401: FoundRefused[401],
          403: FoundRefused[403],
          409: FoundRefused[409],
          502: FoundRefused[502],
          503: FoundRefused[503],
        },
        detail: {
          summary: "Found a community",
          description:
            "Creates a group on unset's group host with the caller as its founder, and keeps unset's grant on it. " +
            "A handle or name made only of names kept for Unset's own accounts is refused (`handle_taken`, `name_reserved`). " +
            "The name is one line of plain text. A name or description with an address on the known-abuse list is " +
            "`content_refused` (shared/text-safety), as a join form or an answer to one is. " +
            "`communities_unavailable` when no group host is configured; `scope_missing` until a member signed in " +
            "before communities existed signs in again; `not_allowed` when the host refuses unset's admission; " +
            "`new_member_limit` while the caller is under the new-account limits (GET /me/trust).",
          tags: ["communities"],
        },
      },
      async ({ session, body, status }) => {
        if (found === undefined) return status(503, problem(503, "communities_unavailable"));
        const names = checkFounding(body, official?.(session.did) === true);
        if (!names.ok)
          return names.refusal === "handle_taken"
            ? status(409, problem(409, "handle_taken"))
            : status(400, problem(400, names.refusal));
        if (official?.(session.did) !== true) {
          const allowed = await trust.allow(session.did, "found");
          if (allowed === "limited") return status(403, problem(403, "new_member_limit"));
          if (allowed === "unavailable") return status(503, problem(503, "trust_unavailable"));
        }
        const about = {
          displayName: names.displayName,
          ...(names.description === undefined ? {} : { description: names.description }),
        };
        const made = await saveScreened(
          textScreens({ author: session.did, space: `the new community ${body.name}` }),
          { collection: "org.atgrp.about", rkey: "self", record: about },
          () => found(session.did, { name: body.name, ...about, joinPolicy: body.joinPolicy ?? "open" }),
        );
        if (made === "refused") return status(400, problem(400, "content_refused"));
        if (made.ok) return status(201, { did: made.did, handle: made.handle });
        switch (made.failure) {
          case "handle_taken":
            return status(409, problem(409, "handle_taken"));
          case "not_allowed":
            return status(403, problem(403, "not_allowed"));
          case "scope_missing":
            return status(403, problem(403, "scope_missing"));
          case "session_ended":
            return status(401, problem(401, "session_ended"));
          case "invalid":
            return status(400, problem(400, "invalid_request"));
          case "failed":
            return status(502, problem(502, "failed"));
          case "incomplete":
            return status(502, problem(502, "incomplete"));
          default:
            return status(503, problem(503, "host_unreachable"));
        }
      },
    )
    .patch(
      "/communities/:actor",
      {
        authz: OWN_WRITES,
        params: CommunityParams,
        parse: "json",
        body: CommunitySettingsBody,
        response: { ...memberRefusals, 204: t.Void() },
        detail: {
          summary: "Change how people join a community",
          description:
            "Sets how people join the community `actor` names: `open` lets anyone in at once, `approval` leaves each " +
            "request waiting for an admin, `invite` takes members by invitation only. The group writes its config " +
            "record (org.atgrp.config) as the caller, whose roles must let them change it; `forbidden` when they may not.",
          tags: ["communities"],
        },
      },
      async ({ session, params, body, status }) => {
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "unavailable"
            ? status(503, problem(503, "communities_unavailable"))
            : refuseMember(status, group.failure);
        const set = await group.membership.setJoinPolicy(session.did, group.did, body.joinPolicy);
        if (set.ok) return status(204, undefined);
        return refuseMember(status, set.failure);
      },
    )
    .get(
      "/communities/:actor/avatar",
      {
        caller: true,
        params: CommunityParams,
        response: { ...memberRefusals, 200: CommunityAvatarRead },
        detail: {
          summary: "A community's avatar, to change it",
          description:
            "The CID of the avatar's file, absent when the community has none, and `cid`, the version of the about " +
            "record holding it, which a change names. Read from the meta space as the caller.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) => {
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "unavailable"
            ? status(503, problem(503, "communities_unavailable"))
            : refuseMember(status, group.failure);
        const read = await group.membership.avatar(session.did, group.did);
        return read.ok ? { ...read.value } : refuseMember(status, read.failure);
      },
    )
    .put(
      "/communities/:actor/avatar",
      {
        authz: OWN_WRITES,
        params: CommunityParams,
        parse: "json",
        body: CommunityAvatarBody,
        response: {
          ...memberRefusals,
          204: t.Void(),
          404: t.Union([StandingRefused[404], CommunityAvatarRefused[404]]),
          409: t.Union([StandingRefused[409], CommunityAvatarRefused[409]]),
          429: CommunityAvatarRefused[429],
          503: t.Union([StandingRefused[503], CommunityAvatarRefused[503]]),
        },
        detail: {
          summary: "Change a community's avatar",
          description:
            "Makes the caller's picture draft `draft` (`POST /me/images`, a scanned WebP) the avatar of the community " +
            "`actor` names: uploaded as the group (com.atproto.repo.uploadBlob) and held by its about record " +
            "(org.atgrp.about) in its meta space, written as the caller, whose roles must let them change it; " +
            "`forbidden` when they may not. `image_draft_missing`: the draft expired or is not the caller's. " +
            "`image_limit`: the group host's upload limits. `cid` is the version the picture was chosen over " +
            "(`GET /communities/{actor}/avatar`): `conflict`, with nothing written, when the about record changed since.",
          tags: ["communities"],
        },
      },
      ({ session, params, body, status }) =>
        inChangeTime(async () => {
          if (images === undefined) return status(503, problem(503, "drafts_unavailable"));
          const draft = await images.draft(session.did, body.draft);
          if (draft === "unavailable") return status(503, problem(503, "drafts_unavailable"));
          if (draft === undefined) return status(404, problem(404, "image_draft_missing"));
          const group = await groupOf(params.actor);
          if (!group.ok)
            return group.failure === "unavailable"
              ? status(503, problem(503, "communities_unavailable"))
              : refuseMember(status, group.failure);
          const set = await tabLease.run(aboutTurn(group.did), () =>
            group.membership.setAvatar(session.did, group.did, draft.webp, body.cid),
          );
          if (set.ok) {
            await draft.saved();
            return status(204, undefined);
          }
          if ("failure" in set) return refuseMember(status, set.failure);
          return set.code === "conflict"
            ? status(409, problem(409, "conflict"))
            : status(429, problem(429, "image_limit"));
        }),
    )
    .delete(
      "/communities/:actor/avatar",
      {
        authz: OWN_WRITES,
        params: CommunityParams,
        query: CommunityAvatarVersion,
        response: {
          ...memberRefusals,
          204: t.Void(),
          409: t.Union([StandingRefused[409], CommunityAvatarRefused[409]]),
        },
        detail: {
          summary: "Take a community's avatar away",
          description:
            "Writes the community's about record without its avatar, as the caller, whose roles must let them change " +
            "it; `forbidden` when they may not. The host then drops the file. `cid` and `conflict` are as for a new " +
            "one; left out, it is a `conflict`.",
          tags: ["communities"],
        },
      },
      ({ session, params, query: { cid }, status }) =>
        inChangeTime(async () => {
          if (cid === undefined) return status(409, problem(409, "conflict"));
          const group = await groupOf(params.actor);
          if (!group.ok)
            return group.failure === "unavailable"
              ? status(503, problem(503, "communities_unavailable"))
              : refuseMember(status, group.failure);
          const set = await tabLease.run(aboutTurn(group.did), () =>
            group.membership.setAvatar(session.did, group.did, null, cid),
          );
          if (set.ok) return status(204, undefined);
          if ("code" in set && set.code === "conflict") return status(409, problem(409, "conflict"));
          return refuseMember(status, "failure" in set ? set.failure : "failed");
        }),
    )
    .get(
      "/communities/:actor/join-form",
      {
        public: true,
        params: CommunityParams,
        response: {
          ...ALWAYS,
          200: JoinFormBody,
          404: CommunityRefused[404],
          502: StandingRefused[502],
          503: CommunityRefused[503],
        },
        detail: {
          summary: "A community's join form",
          description:
            "The rules people asking to join the community `actor` names see, and the questions they answer " +
            "(sh.unset.community.joinForm in its Public space, which anyone may read). Empty when it has none.",
          tags: ["communities"],
        },
      },
      async ({ params, status }) => {
        if (joinForms === undefined) return status(503, problem(503, "communities_unavailable"));
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "not_found"
            ? status(404, problem(404, "not_found"))
            : status(
                503,
                problem(503, group.failure === "unavailable" ? "communities_unavailable" : "host_unreachable"),
              );
        const read = await joinForms.read(group.did);
        if (read.ok)
          return {
            rules: read.value.rules.map((rule) => ({ ...rule })),
            questions: [...read.value.questions],
          };
        return read.failure === "host_unreachable"
          ? status(503, problem(503, "host_unreachable"))
          : status(502, problem(502, "failed"));
      },
    )
    .put(
      "/communities/:actor/join-form",
      {
        authz: OWN_WRITES,
        params: CommunityParams,
        parse: "json",
        body: JoinFormBody,
        response: { ...memberRefusals, 204: t.Void(), 400: JoinFormRefused[400] },
        detail: {
          summary: "Save a community's join form",
          description:
            "Replaces the rules and questions of the community `actor` names: up to 10 rules (a title of up to 64 " +
            "characters, text up to 500) and up to 5 questions of up to 120. Empty entries are dropped; anything " +
            "longer is `invalid_request`. Written as the group, as the caller, whose roles must let them write its " +
            "Public space; `forbidden` when they may not.",
          tags: ["communities"],
        },
      },
      async ({ session, params, body, status }) => {
        const record = joinFormRecord(body);
        if (!record.ok) return status(400, problem(400, "invalid_request"));
        if (joinForms === undefined) return status(503, problem(503, "communities_unavailable"));
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "unavailable"
            ? status(503, problem(503, "communities_unavailable"))
            : refuseMember(status, group.failure);
        const saved = await saveScreened(
          textScreens({ author: session.did, space: `the join form of community ${group.did}` }),
          { collection: JOIN_FORM_COLLECTION, rkey: JOIN_FORM_KEY, record: record.record },
          () => joinForms.write(session.did, group.did, record.record),
        );
        if (saved === "refused") return status(400, problem(400, "content_refused"));
        if (saved.ok) return status(204, undefined);
        return refuseMember(status, saved.failure);
      },
    )
    .get(
      "/me/communities",
      {
        caller: { whileInactive: "leaving a community" },
        response: {
          ...ALWAYS,
          200: MyCommunitiesBody,
          401: MyCommunitiesRefused[401],
          403: MyCommunitiesRefused[403],
          502: MyCommunitiesRefused[502],
          503: MyCommunitiesRefused[503],
        },
        detail: {
          summary: "The communities the caller is in",
          description:
            "The groups on unset's group host the caller is a member of, as the host lists them for the caller " +
            "themselves (org.atgrp.internal.getActorGroups, signed by their PDS). Up to a thousand, " +
            "with `more` when they are in others too, or when one could not be checked just now. Each is shown by its " +
            "verified handle, and only when its DID document names the host. unset keeps no copy.",
          tags: ["communities"],
        },
      },
      async ({ session, status }) => {
        if (membership === undefined) return status(503, problem(503, "communities_unavailable"));
        const listed = await membership.communitiesOf(session.did);
        if (listed.ok)
          return { data: [...listed.value.communities], ...(listed.value.more ? { more: true as const } : {}) };
        return listed.failure === "not_found" || listed.failure === "join_closed" || listed.failure === "last_admin"
          ? status(502, problem(502, "failed"))
          : refuseMember(status, listed.failure);
      },
    )
    .get(
      "/me/communities/:actor",
      {
        caller: { whileInactive: "leaving a community" },
        params: CommunityParams,
        response: { ...memberRefusals, 200: StandingBody },
        detail: {
          summary: "Where the caller stands with a community",
          description:
            "Whether the caller is a member of the community `actor` names, is waiting on their request to join, or " +
            "neither; how it lets people in; how many are in it (members only); and whether the caller may admit people, " +
            "with the newest hundred requests waiting when they may. `moreRequests` says older ones may wait behind them. " +
            "A caller whose account is inactive may admit nobody and is shown no requests.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) =>
        inReadTime(
          async () => {
            const group = await groupOf(params.actor);
            if (!group.ok)
              return group.failure === "unavailable"
                ? status(503, problem(503, "communities_unavailable"))
                : refuseMember(status, group.failure);
            const read = await group.membership.standing(session.did, group.did);
            if (!read.ok) return refuseMember(status, read.failure);
            // Open so that anyone can leave; managing is for an active member, and no decision is no.
            const manages = read.value.admits && (await isActiveMember(authorizer, session)) === "allow";
            const { requests, moreRequests, ...standing } = read.value;
            return standingBody(group.did, manages ? read.value : { ...standing, admits: false });
          },
          () => refuseMember(status, "host_unreachable"),
          readMs,
        ),
    )
    .put(
      "/me/communities/:actor",
      {
        authz: OWN_WRITES,
        params: CommunityParams,
        body: JoinBody,
        response: {
          ...memberRefusals,
          200: StandingBody,
          400: JoinRefused[400],
          409: JoinRefused[409],
        },
        detail: {
          summary: "Join a community",
          description:
            "Asks to join the community `actor` names (org.atgrp.requestJoin as the caller). An open community lets " +
            "them in at once; one that approves members leaves their request waiting, with `answers` to its join " +
            "form's questions in order (`answers_needed` until each has one of up to 250 characters). `questions` are " +
            "those the caller was shown: `questions_changed` when the form asks others by now. `join_closed` " +
            "for one that takes members only by invitation, `host_unreachable` also while the host does not say which it is. " +
            "Asking again changes nothing. Answers where they stand afterwards.",
          tags: ["communities"],
        },
      },
      async ({ session, params, body, status }) => {
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "unavailable"
            ? status(503, problem(503, "communities_unavailable"))
            : refuseMember(status, group.failure);
        const before = await group.membership.standing(session.did, group.did);
        // Unanswered, it does not say whether the community asks its questions first.
        if (!before.ok) return refuseMember(status, before.failure);
        if (before.value.status !== "none") return standingBody(group.did, before.value);
        // Nor does an answer without the policy, which the host gives those who may read the community's settings.
        if (before.value.joinPolicy === undefined) return refuseMember(status, "host_unreachable");
        let message: string | undefined;
        let given: readonly string[] = [];
        if (before.value.joinPolicy === "approval" && joinForms !== undefined) {
          const form = await joinForms.read(group.did);
          if (!form.ok) return refuseMember(status, form.failure);
          if (body?.questions !== undefined && !sameQuestions(form.value.questions, body.questions))
            return status(409, problem(409, "questions_changed"));
          const answers = checkAnswers(form.value.questions, body?.answers);
          if (!answers.ok) return status(400, problem(400, "answers_needed"));
          given = answers.answers;
          message = joinMessage(form.value.questions, given);
        }
        const joined = await saveScreened(
          textScreens({ author: session.did, space: `a request to join community ${group.did}` }),
          { collection: "org.atgrp.joinRequest", rkey: "self", record: { answers: given } },
          () => group.membership.join(session.did, group.did, message),
        );
        if (joined === "refused") return status(400, problem(400, "content_refused"));
        if (!joined.ok) return refuseMember(status, joined.failure);
        if (joined.value === "pending")
          // The join stands whether or not admins hear of it; wiring/communities.ts logs a failed notice.
          // ast-grep-ignore: no-silent-catch
          void notices?.requested(group.did, group.handle, session.did).catch(() => undefined);
        const after = await group.membership.standing(session.did, group.did);
        if (after.ok) return standingBody(group.did, after.value);
        return { did: group.did, status: joined.value, admits: false, tabs: ["public" as const] };
      },
    )
    .delete(
      "/me/communities/:actor",
      {
        caller: { whileInactive: "leaving a community" },
        params: CommunityParams,
        response: { ...memberRefusals, 204: t.Void() },
        detail: {
          summary: "Leave a community",
          description:
            "Leaves the community `actor` names, or withdraws the caller's waiting request to join it. " +
            "`last_admin` when the caller is its only admin. Leaving one the caller is not in changes nothing.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) => {
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "unavailable"
            ? status(503, problem(503, "communities_unavailable"))
            : refuseMember(status, group.failure);
        const left = await group.membership.leave(session.did, group.did);
        if (!left.ok) return refuseMember(status, left.failure);
        // The member has left whether or not their notices are cleared; wiring/communities.ts logs a failure.
        // ast-grep-ignore: no-silent-catch
        void notices?.left(group.did, session.did).catch(() => undefined);
        return status(204, undefined);
      },
    )
    .put(
      "/communities/:actor/members/:did",
      {
        authz: OWN_WRITES,
        params: CommunityPersonParams,
        body: NoBody,
        response: { ...memberRefusals, 204: t.Void() },
        detail: {
          summary: "Let someone into a community",
          description:
            "Admits `did`, who asked to join the community `actor` names, with the member role: the group writes " +
            "their membership, as the caller, whose roles must let them admit. `forbidden` when they may not, or " +
            "when `did` has no request waiting.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) => {
        const requester = parseDid(params.did);
        if (requester === null) return refuseMember(status, "not_found");
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "unavailable"
            ? status(503, problem(503, "communities_unavailable"))
            : refuseMember(status, group.failure);
        // As for someone who did not ask: the list the caller was shown does not name them.
        if ((await inactiveAmong([requester])).has(requester)) return refuseMember(status, "forbidden");
        const admitted = await group.membership.answer(session.did, group.did, requester, true);
        if (!admitted.ok) return refuseMember(status, admitted.failure);
        // The member is in whether or not they hear of it; wiring/communities.ts logs a failed notice.
        // ast-grep-ignore: no-silent-catch
        void notices?.admitted(group.did, group.handle, requester).catch(() => undefined);
        return status(204, undefined);
      },
    )
    .delete(
      "/communities/:actor/requests/:did",
      {
        authz: OWN_WRITES,
        params: CommunityPersonParams,
        response: { ...memberRefusals, 204: t.Void() },
        detail: {
          summary: "Turn down a request to join a community",
          description:
            "Turns down the request `did` made to join the community `actor` names (org.atgrp.denyJoinRequest as " +
            "the caller). `forbidden` when the caller may not admit people, or when `did` has no request waiting.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) => {
        const requester = parseDid(params.did);
        if (requester === null) return refuseMember(status, "not_found");
        const group = await groupOf(params.actor);
        if (!group.ok)
          return group.failure === "unavailable"
            ? status(503, problem(503, "communities_unavailable"))
            : refuseMember(status, group.failure);
        const denied = await group.membership.answer(session.did, group.did, requester, false);
        if (denied.ok) return status(204, undefined);
        return refuseMember(status, denied.failure);
      },
    )
    .get(
      "/communities/:actor/activity",
      {
        caller: true,
        params: CommunityParams,
        query: ActivityQuery,
        response: { ...memberRefusals, 200: ActivityBody },
        detail: {
          summary: "A community's activity",
          description:
            "What happened in the community `actor` names, newest first, fifty at a time: who joined, from the " +
            "membership records in its members space (the newest five thousand), read as the caller, so `forbidden` unless the group host lets " +
            "them read it; and, to a caller whose roles let them admit people, the newest hundred requests waiting to join. " +
            "`limited` is set when there are, or may be, older ones than those.",
          tags: ["communities"],
        },
      },
      async ({ session, params, query, status }) =>
        inReadTime(
          async () => {
            const group = await groupOf(params.actor);
            if (!group.ok)
              return group.failure === "unavailable"
                ? status(503, problem(503, "communities_unavailable"))
                : refuseMember(status, group.failure);
            const [joined, standing] = await Promise.all([
              group.membership.joined(session.did, group.did),
              group.membership.standing(session.did, group.did),
            ]);
            if (!joined.ok) return refuseMember(status, joined.failure);
            // Without it the page would say nobody is asking to join, when the host has not said.
            if (!standing.ok) return refuseMember(status, standing.failure);
            const entries = activityEntries(joined.value.joined, standing.value.requests ?? []);
            const page = activityPage(entries, query.cursor);
            return {
              data: await named(page.entries),
              ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
              ...(joined.value.more || standing.value.moreRequests ? { limited: true as const } : {}),
            };
          },
          () => refuseMember(status, "host_unreachable"),
          readMs,
        ),
    )
    .get(
      "/communities/:actor/members",
      {
        caller: true,
        params: CommunityParams,
        query: MembersQuery,
        response: { ...memberRefusals, 200: MembersBody },
        detail: {
          summary: "A community's members",
          description:
            "The members of the community `actor` names, a hundred at a time by DID, each with their roles; " +
            "`cursor` leads on to the next. For a caller the group host lets read its members (org.atgrp.internal.listMembers as the caller); `forbidden` otherwise. " +
            "`handle` is one that verifies both ways, `lastHandle` the last that did while it cannot be checked.",
          tags: ["communities"],
        },
      },
      async ({ session, params, query, status }) =>
        inReadTime(
          async () => {
            const group = await groupOf(params.actor);
            if (!group.ok)
              return group.failure === "unavailable"
                ? status(503, problem(503, "communities_unavailable"))
                : refuseMember(status, group.failure);
            const listed = await group.membership.members(session.did, group.did, query.cursor);
            if (!listed.ok) return refuseMember(status, listed.failure);
            const { cursor } = listed.value;
            const members = await named(listed.value.members);
            return {
              data: members.map((member) => ({ ...member, roles: [...member.roles] })),
              ...(cursor === undefined ? {} : { cursor }),
            };
          },
          () => refuseMember(status, "host_unreachable"),
          readMs,
        ),
    )
    .get(
      "/communities/:actor/tabs/public",
      {
        public: true,
        params: CommunityParams,
        response: {
          ...ALWAYS,
          200: TabBody,
          404: PublicTabRefused[404],
          502: PublicTabRefused[502],
          503: PublicTabRefused[503],
        },
        detail: {
          summary: "A community's Public tab",
          description:
            "The cards on the Public tab of the community `actor` names, in page order: the group's own page in its " +
            "public space (sh.unset.community, skey `public`), which anyone may read. None until it is filled.",
          tags: ["communities"],
        },
      },
      async ({ params, status }) => {
        const group = await groupOf(params.actor);
        if (!group.ok || tabs === undefined)
          return !group.ok && group.failure !== "unavailable"
            ? group.failure === "not_found"
              ? status(404, problem(404, "not_found"))
              : status(503, problem(503, "host_unreachable"))
            : status(503, problem(503, "communities_unavailable"));
        const read = await tabs(group.did, { tab: "public" });
        if (read.ok) return { cards: presentCards(read.value) };
        return read.failure === "host_unreachable"
          ? status(503, problem(503, "host_unreachable"))
          : status(502, problem(502, "failed"));
      },
    )
    .get(
      "/communities/:actor/tabs/:tab",
      {
        caller: true,
        params: RoleTabParams,
        response: { ...memberRefusals, 200: TabBody },
        detail: {
          summary: "A community's Members or Admins tab",
          description:
            "The cards on the tab `tab` of the community `actor` names, in page order, read as the caller " +
            "(org.atgrp.internal.listSpaceRecords, signed by their PDS): `forbidden` unless the group host lets them " +
            "read that space, which Members lets members and every role above them read, and Admins only admins; " +
            "`scope_missing` when their sign-in predates unset asking to read its pictures " +
            "(org.atgrp.internal.getSpaceBlob), so they sign in again rather than see it without them. None until it is filled.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) =>
        inReadTime(
          async () => {
            const group = await groupOf(params.actor);
            if (!group.ok || tabs === undefined)
              return !group.ok && group.failure !== "unavailable"
                ? refuseMember(status, group.failure)
                : status(503, problem(503, "communities_unavailable"));
            const read = await tabs(group.did, { tab: params.tab, member: session.did });
            if (read.ok) return { cards: presentCards(read.value) };
            return refuseMember(status, read.failure);
          },
          () => refuseMember(status, "host_unreachable"),
          readMs,
        ),
    )
    .get(
      "/communities/:actor/tabs/:tab/documents",
      {
        caller: true,
        params: TabParams,
        response: { ...memberRefusals, 200: OwnedDocumentsBody },
        detail: {
          summary: "A community tab's cards, to edit",
          description:
            "The cards of the community tab `tab`, as `GET /me/page/documents` gives the caller's own, for a caller " +
            "the group host lets write there as the group (org.atgrp.internal.getGroupAuth); `forbidden` otherwise, and " +
            "`scope_missing` on a role tab as GET /communities/:actor/tabs/:tab says. None for a tab never saved.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) =>
        inReadTime(
          async () => {
            const tab = await tabOf(params);
            if (!tab.ok) return refuseTab(status, tab.failure);
            const store = await tab.openFor(session.did);
            if (!store.ok) return refuseMember(status, store.failure);
            const read = await readOwnedDocuments(store.value, tab.group);
            if (!read.ok) return refuseMember(status, memberFailureOf(read.reason));
            return { cards: read.cards.map((card) => ({ ...card })) };
          },
          () => refuseMember(status, "host_unreachable"),
          readMs,
        ),
    )
    .get(
      "/communities/:actor/tabs/:tab/pictures",
      {
        caller: true,
        params: TabParams,
        response: { ...memberRefusals, 200: TabPicturesBody },
        detail: {
          summary: "A community tab's pictures, to choose from",
          description:
            "The `sh.unset.embed.image` records in the community tab `tab`'s space, newest first, for a caller the " +
            "group host lets write there as the group (org.atgrp.internal.getGroupAuth); `forbidden` otherwise. Each " +
            "is drawn through `GET /users/:actor/images/:rkey/:cid` with the community's DID. None for a tab never saved.",
          tags: ["communities"],
        },
      },
      async ({ session, params, status }) =>
        inReadTime(
          async () => {
            const tab = await tabOf(params);
            if (!tab.ok) return refuseTab(status, tab.failure);
            const store = await tab.openFor(session.did);
            if (!store.ok) return refuseMember(status, store.failure);
            const listed = await store.value.listRecords(tab.group, IMAGE_COLLECTION);
            if (!listed.ok) return refuseMember(status, memberFailureOf(listed.failure));
            return {
              did: tab.group,
              data: listed.records.flatMap(({ rkey, cid, value }) => {
                const parsed = parseImageRecord(value);
                if (!parsed.ok || parsed.record.aspectRatio === undefined) return [];
                const { width, height } = parsed.record.aspectRatio;
                return [{ rkey, cid, width, height }];
              }),
            };
          },
          () => refuseMember(status, "host_unreachable"),
          readMs,
        ),
    )
    .patch(
      "/communities/:actor/tabs/:tab/documents",
      {
        authz: OWN_WRITES,
        parse: "json",
        params: TabParams,
        body: DocumentEditBody,
        response: {
          ...memberRefusals,
          200: SavedDocumentsBody,
          400: BadTabBody,
          503: TabSaveBusy,
        },
        detail: {
          summary: "Save a community tab's cards",
          description:
            "Saves the community tab `tab` as `PATCH /me/page/documents` saves the caller's own page, written as the " +
            "group in its tab space (com.atproto.space.applyWrites with a token the group host gives the caller); the " +
            "first save makes the space. A picture is the caller's own draft (`POST /me/images`), uploaded as the " +
            "group with its library image record in the tab's space; `image_limit` refuses a card whose picture the " +
            "host will not take now (its daily upload limit, or its file size). `forbidden` for a caller the host " +
            "lets write nothing there.",
          tags: ["communities"],
        },
      },
      ({ session, params, body, status }) =>
        inChangeTime(async () => {
          if (!namesEachCardOnce(body.documents)) return status(400, problem(400, "invalid_request"));
          const tab = await tabOf(params);
          if (!tab.ok) return refuseTab(status, tab.failure);
          // The store reads the tab as it is made, so that is inside the turn too.
          return tabLease.run(`${tab.group} ${params.tab}`, async () => {
            const store = await tab.openFor(session.did);
            if (!store.ok) return refuseMember(status, store.failure);
            const result = await saveOwnedDocuments(
              tabLease.guard(store.value),
              tab.group,
              body.documents,
              new Date().toISOString(),
              // A draft is the admin's own upload, kept under their DID; it is published as the group's.
              images === undefined ? undefined : { draft: (_group, id) => images.draft(session.did, id) },
              textScreens({ author: session.did, space: `community ${tab.group}, tab ${params.tab}` }),
            );
            return savedBody(result);
          });
        }),
    );
}
