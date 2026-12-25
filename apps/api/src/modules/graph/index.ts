// Follows, friendships and the requests between members, and who the caller picked for their "People I choose"
// pages. Each route acts as the caller, on their own records and the other account's inbox (src/modules/graph).
import { Elysia } from "elysia";
import type { Authorizer } from "../../shared/authz/index.ts";
import { CHOSEN_LIMIT, type Failure, type Removed } from "./graph.ts";
import { CHANGED, type Changed } from "./types.ts";
import type { Did, HandleNames } from "../../shared/identity/index.ts";
import { authz } from "../../shared/http/route-guards.ts";
import { ALWAYS, Problem, problem } from "../../shared/http/problem.ts";
import { NoBody } from "../../shared/http/schema.ts";
import { unreachable } from "../../utils/unreachable.ts";
import type { PublicProfilesPort } from "../profile/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import type { TrustPort } from "../account/trust/contracts.ts";
import {
  ActorParams,
  ActorText,
  AskedBody,
  IdentityBody,
  AnswerBody,
  AnsweredBody,
  ChosenBody,
  DidParams,
  GraphRefused,
  HiddenBody,
  InboxBody,
  InboxQuery,
  EndQuery,
  KindParams,
  RelationshipBody,
  SafetyBody,
  StateBody,
} from "./model.ts";
import type { GraphPort } from "./contracts.ts";
import { within } from "../../utils/within.ts";

export type GraphDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly graph: GraphPort;
  readonly publicProfiles: PublicProfilesPort;
  readonly authorizer: Authorizer;
  readonly trust: Pick<TrustPort, "allow" | "refund" | "newcomer">;
};

const refusals = { ...GraphRefused, ...ALWAYS, 400: GraphRefused[400] };

/** The answer for a failure, by the one status each has. */
function refusal<S extends (code: never, body: never) => unknown>(status: S, failure: Failure | Changed) {
  const send = status as unknown as (code: number, body: unknown) => never;
  switch (failure) {
    case "self":
      return send(400, problem(400, failure));
    case "session_ended":
      return send(401, problem(401, failure));
    case "scope_missing":
    case "blocked":
    case "requests_closed":
      return send(403, problem(403, failure));
    case "inbox_missing":
    case "chosen_full":
    case "already_friends":
    case "friendship_changed":
      return send(409, problem(409, failure));
    case "failed":
      return send(502, problem(502, failure));
    case "busy":
    case "pds_unreachable":
      return send(503, problem(503, failure));
    default:
      return unreachable(failure);
  }
}

/** The answer for a new member's ask that their limits refused, or could not be checked. */
function limitRefusal<S extends (code: never, body: never) => unknown>(status: S, allowed: "limited" | "unavailable") {
  const send = status as unknown as (code: number, body: unknown) => never;
  return allowed === "limited"
    ? send(429, problem(429, "new_member_limit"))
    : send(503, problem(503, "trust_unavailable"));
}

const waitingOf = (removed: Removed | undefined) => (removed?.waiting ? { waiting: true as const } : {});

/** How long a list of accounts waits for one's name: anyone can put a slow host behind theirs. */
const NAME_PATIENCE_MS = 5_000;
const UNREAD_PROFILE = { ok: false, reason: "unavailable" } as const;
const NO_NAMES: HandleNames = {};

export function plugin({ sessions, graph, publicProfiles, authorizer, trust }: GraphDeps) {
  /** The handle and display name of each account, from its public profile; none when it cannot be read in time. */
  const named = async <T extends { readonly did: Did }>(entries: readonly T[]) =>
    Promise.all(
      entries.map(async (entry) => {
        const read = await within(publicProfiles.read(entry.did), NAME_PATIENCE_MS, UNREAD_PROFILE);
        const { handle, lastHandle } = read.ok ? read.profile : read.reason === "no_records" ? read : NO_NAMES;
        const displayName = read.ok ? read.profile.displayName : undefined;
        return {
          ...entry,
          ...(handle === undefined ? {} : { handle }),
          ...(lastHandle === undefined ? {} : { lastHandle }),
          ...(displayName === undefined ? {} : { displayName }),
        };
      }),
    );

  return new Elysia({ name: "graph" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/users/:actor/relationship",
      {
        authz: { resource: "profile", action: "read" },
        params: ActorParams,
        response: { 200: RelationshipBody, ...refusals },
        detail: {
          summary: "The caller's follow and friendship with an account",
          description: "Applies the notices that account left in the caller's inbox first, so an answer shows at once.",
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const did = params.actor as Did;
        // The notices this account left the caller first, so an approval or an ending shows at once; a failed read
        // leaves the caller's side as it was.
        const held = await graph.relationship(session.did, did);
        return held.ok ? held.value : refusal(status, held.failure);
      },
    )
    .put(
      "/users/:actor/block",
      {
        authz: { resource: "profile", action: "update" },
        params: ActorParams,
        body: NoBody,
        response: { 200: SafetyBody, ...refusals },
        detail: {
          summary: "Block an account",
          description:
            "Kept private, in the caller's own space. Bars the account from the caller's inbox, takes it out of the " +
            "caller's followers, friends and people chosen, takes its friend request out of the caller's " +
            "notifications, and ends the caller's follow and friendship with it. " +
            "The caller's public page stays public. Holds from the moment it is asked for; `waiting` says that a data " +
            "server is still to be told. Safe to repeat.",
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const done = await graph.block(session.did, params.actor as Did);
        return done.ok ? { on: true, ...waitingOf(done.value) } : refusal(status, done.failure);
      },
    )
    .delete(
      "/users/:actor/block",
      {
        authz: { resource: "profile", action: "update" },
        params: ActorParams,
        response: { 200: SafetyBody, ...refusals },
        detail: {
          summary: "Unblock an account",
          description: "Lets the account write to the caller's inbox again; what the block ended stays ended.",
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const done = await graph.unblock(session.did, params.actor as Did);
        return done.ok ? { on: false } : refusal(status, done.failure);
      },
    )
    .put(
      "/users/:actor/mute",
      {
        authz: { resource: "profile", action: "update" },
        params: ActorParams,
        body: NoBody,
        response: { 200: SafetyBody, ...refusals },
        detail: {
          summary: "Mute an account",
          description:
            "Kept private, in the caller's own space. Only hides the account from what unset shows the caller.",
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const done = await graph.mute(session.did, params.actor as Did, true);
        return done.ok ? { on: true } : refusal(status, done.failure);
      },
    )
    .delete(
      "/users/:actor/mute",
      {
        authz: { resource: "profile", action: "update" },
        params: ActorParams,
        response: { 200: SafetyBody, ...refusals },
        detail: { summary: "Unmute an account", tags: ["graph"] },
      },
      async ({ session, params, status }) => {
        const done = await graph.mute(session.did, params.actor as Did, false);
        return done.ok ? { on: false } : refusal(status, done.failure);
      },
    )
    .put(
      "/users/:actor/:kind",
      {
        authz: { resource: "profile", action: "update" },
        params: KindParams,
        body: NoBody,
        response: { 200: AskedBody, ...refusals },
        detail: {
          summary: "Follow an account, or ask to be friends",
          description:
            "A follow is made at once: anyone may follow anyone. A friendship is asked for: the request waits in the " +
            "account's inbox and the caller's side is pending until it answers; `friendship` names it, for taking back " +
            "exactly that one. When the account blocked the caller " +
            "both look made on the caller's side, so the block is not revealed, and let the caller in nowhere, also once it " +
            "is lifted. Someone the caller blocked is refused with `blocked`. " +
            "An account that never used unset has no inbox: `inbox_missing`. A new member who used today's follows " +
            "or friend requests is refused with `new_member_limit` (GET /me/trust).",
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const at = new Date();
        const allowed = await trust.allow(session.did, params.kind, at);
        if (allowed === "limited" || allowed === "unavailable") return limitRefusal(status, allowed);
        const asked = await graph.ask(session.did, params.actor as Did, params.kind);
        if (asked.ok) return asked.value;
        if (allowed === "charged") await trust.refund(session.did, params.kind, at);
        return refusal(status, asked.failure);
      },
    )
    .delete(
      "/users/:actor/:kind",
      {
        authz: { resource: "profile", action: "update" },
        params: KindParams,
        query: EndQuery,
        response: { 200: StateBody, ...refusals },
        detail: {
          summary: "Withdraw a request, unfollow, or end a friendship",
          description:
            "An accepted follow or friendship ends with a notice in the other account's inbox. Unfollowing holds from " +
            'now on, as taking someone off "People I choose" does. `friendship`, as the relationship names it, keeps an ' +
            "older page from ending a newer friendship: where the caller has another one with the account by now, " +
            "nothing is done and the answer is `friendship_changed`, as it is for a friendship without it.",
          tags: ["graph"],
        },
      },
      async ({ session, params, query, status }) => {
        if (params.kind === "friend" && query.friendship === undefined) return refusal(status, CHANGED.failure);
        const ended = await graph.end(session.did, params.actor as Did, params.kind, query.friendship);
        return ended.ok ? { state: "none" as const, ...waitingOf(ended.value) } : refusal(status, ended.failure);
      },
    )
    .get(
      "/me/inbox",
      {
        authz: { resource: "account", action: "read_notifications" },
        query: InboxQuery,
        response: { 200: InboxBody, ...refusals },
        detail: {
          summary: "Requests and notices others left for the caller",
          description:
            "Reads the caller's inbox space now (made on the first read): friend requests not yet answered, newest " +
            "first, and the notices others left. Reading applies those notices to the caller's own records (a " +
            "friendship accepted or ended). `newMember` marks an asker still under the new-account limits. Anyone may " +
            "write an inbox, so one answer takes the writers it has time for; `cursor` says there are more and asks " +
            "for them.",
          tags: ["graph"],
        },
      },
      async ({ session, query, status }) => {
        const read = await graph.inbox(session.did, query.cursor);
        if (!read.ok) return refusal(status, read.failure);
        const requests = await Promise.all(
          (await named(read.value.requests)).map(async (request) =>
            (await trust.newcomer(request.did)) ? { ...request, newMember: true as const } : request,
          ),
        );
        const { cursor } = read.value;
        return { requests, notices: await named(read.value.notices), ...(cursor === undefined ? {} : { cursor }) };
      },
    )
    .post(
      "/me/inbox/answers",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: AnswerBody,
        response: { 200: AnsweredBody, ...refusals },
        detail: {
          summary: "Approve or deny a friend request",
          description:
            "Keeps the answer in the caller's private space. Approving lets the asker read the caller's pages for " +
            "friends and leaves them a notice; the friendship is then mutual. Follows need no answer. Denying takes back " +
            "an approval that did not go through. It holds from now on, also when the caller's data server does not " +
            "answer: then `waiting`, and unset tells it later. Denying somebody who is a friend by now ends nothing: " +
            "`already_friends`. `request` is the one that is answered, as the inbox names it: where that one was withdrawn, " +
            "answered or replaced by now, or the caller's own setting hides it from an approval, nothing is done and the " +
            "answer is `friendship_changed`.",
          tags: ["graph"],
        },
      },
      async ({ session, body, status }) => {
        const answered = await graph.answer(session.did, body.did as Did, body.answer === "approved", body.request);
        return answered.ok ? { ...body, ...waitingOf(answered.value) } : refusal(status, answered.failure);
      },
    )
    .delete(
      "/me/followers/:did",
      {
        authz: { resource: "profile", action: "update" },
        params: DidParams,
        response: { 200: StateBody, ...refusals },
        detail: {
          summary: "Stop an account following the caller",
          description: 'Holds from now on, as taking someone off "People I choose" does. They can follow again.',
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const removed = await graph.removeFollower(session.did, params.did as Did);
        return removed.ok ? { state: "none" as const, ...waitingOf(removed.value) } : refusal(status, removed.failure);
      },
    )
    .get(
      "/me/hidden",
      {
        authz: { resource: "profile", action: "read" },
        response: { 200: HiddenBody, ...refusals },
        detail: {
          summary: "The accounts the caller blocked and muted",
          description: "Read from the caller's private space, each with its handle and name when its profile reads.",
          tags: ["graph"],
        },
      },
      async ({ session, status }) => {
        const held = await graph.hidden(session.did);
        if (!held.ok) return refusal(status, held.failure);
        const people = (dids: ReadonlySet<string>) => named([...dids].map((did) => ({ did: did as Did })));
        return {
          blocked: await people(held.value.blocked),
          muted: await people(held.value.muted),
        };
      },
    )
    .get(
      "/users/:actor/identity",
      {
        authz: { resource: "profile", action: "read" },
        params: ActorText,
        response: {
          200: IdentityBody,
          404: Problem(404, ["not_found"]),
          ...refusals,
        },
        detail: {
          summary: "Any account's DID and handle, by handle or DID",
          description:
            'For picking people from anywhere on the network ("People I choose"): the account need not use unset.',
          tags: ["graph"],
        },
      },
      async ({ params, status }) => {
        const read = await publicProfiles.read(params.actor);
        if (read.ok || read.reason === "no_records") {
          const { did, handle, lastHandle } = read.ok ? read.profile : read;
          return {
            did: did as Did,
            ...(handle === undefined ? {} : { handle }),
            ...(lastHandle === undefined ? {} : { lastHandle }),
          };
        }
        if (read.reason === "not_found") return status(404, problem(404, "not_found"));
        return refusal(status, read.reason === "unavailable" ? "pds_unreachable" : "failed");
      },
    )
    .get(
      "/me/chosen",
      {
        authz: { resource: "profile", action: "read" },
        response: { 200: ChosenBody, ...refusals },
        detail: {
          summary: 'Who the caller picked for their "People I choose" pages',
          tags: ["graph"],
        },
      },
      async ({ session, status }) => {
        const held = await graph.chosen(session.did);
        return held.ok ? { members: [...held.value] } : refusal(status, held.failure);
      },
    )
    .put(
      "/me/chosen/:did",
      {
        authz: { resource: "profile", action: "update" },
        params: DidParams,
        body: NoBody,
        response: { 200: SafetyBody, ...refusals },
        detail: {
          summary: 'Add an account to the caller\'s "People I choose"',
          description:
            `Anyone on the network but the caller and accounts they blocked, up to ${CHOSEN_LIMIT} people ` +
            "(chosen_full); the space host admits them to read those pages.",
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const done = await graph.choose(session.did, params.did as Did, true);
        return done.ok ? { on: true } : refusal(status, done.failure);
      },
    )
    .delete(
      "/me/chosen/:did",
      {
        authz: { resource: "profile", action: "update" },
        params: DidParams,
        response: { 200: SafetyBody, ...refusals },
        detail: {
          summary: 'Take an account off the caller\'s "People I choose"',
          description:
            "Holds from now on, also when the caller's data server does not answer: then `waiting`, and unset tells it " +
            "once it does.",
          tags: ["graph"],
        },
      },
      async ({ session, params, status }) => {
        const done = await graph.choose(session.did, params.did as Did, false);
        return done.ok ? { on: false, ...waitingOf(done.value) } : refusal(status, done.failure);
      },
    );
}
