import type { RoleTab } from "../../community-tabs.ts";
import type { CommunityTab } from "../../community-tabs.ts";
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { DocumentDraft, JoinForm, JoinPolicy } from "../accounts/index.ts";
import { documentBody, mustBeEditable } from "./cards.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, codeOf, type CodesOf, mapped } from "./responses.ts";

const COMMUNITY = {
  no_session: "login.session_ended",
  session_ended: "login.reconnect",
  scope_missing: "community.sign_in_again",
  forbidden: "profile.forbidden",
  not_allowed: "community.not_allowed",
  handle_taken: "community.handle_taken",
  name_reserved: "community.name_reserved",
  content_refused: "profile.text_refused",
  invalid_request: "community.unavailable",
  failed: "community.unavailable",
  incomplete: "community.incomplete",
  host_unreachable: "community.unavailable",
  authorization_unavailable: "community.unavailable",
  communities_unavailable: "community.unavailable",
  new_member_limit: "community.new_member_limit",
  trust_unavailable: "community.unavailable",
} as const satisfies Record<CodesOf<Api["communities"]["post"]>, ErrorCode>;

const READ = {
  not_found: "http.not_found",
  invalid_request: "http.not_found",
  failed: "service.unavailable",
  host_unreachable: "service.unavailable",
  communities_unavailable: "http.not_found",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["get"]>, ErrorCode>;

const LISTED = {
  invalid_request: "community.unreachable",
  failed: "community.unreachable",
  host_unreachable: "community.unreachable",
} as const satisfies Record<Exclude<CodesOf<Api["communities"]["get"]>, "communities_unavailable">, ErrorCode>;

const PUBLIC_TAB = {
  not_found: "http.not_found",
  invalid_request: "http.not_found",
  failed: "community.unreachable",
  host_unreachable: "community.unreachable",
  communities_unavailable: "community.unreachable",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["tabs"]["public"]["get"]>, ErrorCode>;

const TAB_EDIT = {
  no_session: "login.session_ended",
  session_ended: "login.reconnect",
  scope_missing: "community.tab_sign_in_again",
  forbidden: "community.not_an_editor",
  not_found: "http.not_found",
  join_closed: "community.unreachable",
  last_admin: "community.unreachable",
  invalid_request: "community.card_invalid",
  busy: "page.busy",
  failed: "community.unreachable",
  authorization_unavailable: "community.unreachable",
  host_unreachable: "community.unreachable",
  communities_unavailable: "community.unreachable",
} as const satisfies Record<
  CodesOf<
    | Api["communities"][":actor"]["tabs"][":tab"]["documents"]["get"]
    | Api["communities"][":actor"]["tabs"][":tab"]["documents"]["patch"]
    | Api["communities"][":actor"]["tabs"][":tab"]["pictures"]["get"]
  >,
  ErrorCode
>;

const MEMBER = {
  no_session: "login.session_ended",
  session_ended: "login.reconnect",
  scope_missing: "community.renew_sign_in",
  forbidden: "community.members_hidden",
  not_found: "http.not_found",
  join_closed: "community.join_closed",
  last_admin: "community.last_admin",
  answers_needed: "community.answers_needed",
  questions_changed: "community.questions_changed",
  content_refused: "profile.text_refused",
  invalid_request: "http.not_found",
  failed: "community.unreachable",
  authorization_unavailable: "community.unreachable",
  host_unreachable: "community.unreachable",
  communities_unavailable: "community.unreachable",
} as const satisfies Record<
  CodesOf<
    | Api["me"]["communities"]["get"]
    | Api["me"]["communities"][":actor"]["get"]
    | Api["me"]["communities"][":actor"]["put"]
    | Api["me"]["communities"][":actor"]["delete"]
    | Api["communities"][":actor"]["members"]["get"]
  >,
  ErrorCode
>;

const ROLE_TAB = {
  ...MEMBER,
  scope_missing: "community.tab_sign_in_again",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["tabs"][":tab"]["get"]>, ErrorCode>;

const ANSWER = {
  ...MEMBER,
  forbidden: "community.request_gone",
} as const satisfies Record<
  CodesOf<
    Api["communities"][":actor"]["members"][":did"]["put"] | Api["communities"][":actor"]["requests"][":did"]["delete"]
  >,
  ErrorCode
>;

const SETTINGS = {
  ...MEMBER,
  forbidden: "community.settings_forbidden",
  invalid_request: "community.unreachable",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["patch"]>, ErrorCode>;

const AVATAR = {
  ...SETTINGS,
  image_draft_missing: "picture.unavailable",
  drafts_unavailable: "picture.unavailable",
  image_limit: "community.picture_limit",
  conflict: "profile.conflict",
} as const satisfies Record<
  CodesOf<Api["communities"][":actor"]["avatar"]["put"] | Api["communities"][":actor"]["avatar"]["delete"]>,
  ErrorCode
>;

const JOIN_FORM_EDIT = {
  ...TAB_EDIT,
  content_refused: "profile.text_refused",
  forbidden: "community.settings_forbidden",
  invalid_request: "community.join_form_invalid",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["join-form"]["put"]>, ErrorCode>;

export function createCommunities(client: BackendClient) {
  const { api, as } = client;
  return {
    /** A community by its handle or DID, as anyone sees it; without `about`, only its members may read who it is. */
    community: (actor: string, deadline: AbortSignal) =>
      answer(
        () => api.communities({ actor }).get({ fetch: { signal: deadline } }),
        READ,
        (data) => ({ community: data }),
      ),

    /** The newest communities anyone can find, those whose about is public; none while communities are not set up. */
    listedCommunities: (deadline: AbortSignal) =>
      call(async () => {
        const result = await api.communities.get({ fetch: { signal: deadline } });
        if (result.error) {
          if (codeOf(result.error) === "communities_unavailable") return { ok: true as const, communities: [] };
          return mapped(result.error, LISTED);
        }
        return { ok: true as const, communities: result.data.data };
      }),

    /** A community's rules and the questions people asking to join it answer; anyone may read them. */
    communityJoinForm: (actor: string, deadline: AbortSignal) =>
      answer(
        () => api.communities({ actor })["join-form"].get({ fetch: { signal: deadline } }),
        PUBLIC_TAB,
        (data) => ({
          form: data,
        }),
      ),

    /** The communities the member is in, as the group host lists them for them. */
    myCommunities: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.communities.get(as(token, deadline)),
        MEMBER,
        (data) => ({ communities: data.data, more: data.more === true }),
      ),

    /** What follows a new community's name in its handle, such as `.c.unset.name`. */
    communityHandleDomain: (deadline: AbortSignal) =>
      answer(
        () => api.communities["handle-domain"].get({ fetch: { signal: deadline } }),
        PUBLIC_TAB,
        (data) => ({
          domain: data.domain,
        }),
      ),

    /** A community's members, a hundred at a time, for a member the group host lets read them. */
    communityMembers: (token: string, actor: string, cursor: string | undefined, deadline: AbortSignal) =>
      answer(
        () =>
          api
            .communities({ actor })
            .members.get({ ...as(token, deadline), query: cursor === undefined ? {} : { cursor } }),
        MEMBER,
        ({ data, cursor: next }) => ({ members: data, ...(next === undefined ? {} : { cursor: next }) }),
      ),

    /** A community's activity, newest first, fifty at a time, for a member the group host lets read its members. */
    communityActivity: (token: string, actor: string, cursor: string | undefined, deadline: AbortSignal) =>
      answer(
        () =>
          api
            .communities({ actor })
            .activity.get({ ...as(token, deadline), query: cursor === undefined ? {} : { cursor } }),
        MEMBER,
        ({ data, cursor: next, limited }) => ({
          entries: data,
          ...(next === undefined ? {} : { cursor: next }),
          ...(limited === undefined ? {} : { limited }),
        }),
      ),

    /** A community tab's cards with the keys a save names them by, for a member who may edit the tab as the group. */
    communityTabCards: (token: string, actor: string, tab: CommunityTab, deadline: AbortSignal) =>
      call(async () => {
        const result = await api.communities({ actor }).tabs({ tab }).documents.get(as(token, deadline));
        if (result.error) return mapped(result.error, TAB_EDIT);
        const { cards } = result.data;
        mustBeEditable(cards);
        return { ok: true as const, cards };
      }),

    /** A community tab's pictures, newest first, and the community's DID, for a member who may edit the tab as the group. */
    communityTabPictures: (token: string, actor: string, tab: CommunityTab, deadline: AbortSignal) =>
      answer(
        () => api.communities({ actor }).tabs({ tab }).pictures.get(as(token, deadline)),
        TAB_EDIT,
        (data) => ({
          did: data.did,
          pictures: data.data,
        }),
      ),

    /** The cards on a community's Public tab, for anyone; or on a role tab, read as the member `token` names. */
    communityTab: (
      actor: string,
      tab: { readonly tab: "public" } | { readonly tab: RoleTab; readonly token: string },
      deadline: AbortSignal,
    ) =>
      call(async () => {
        const tabs = api.communities({ actor }).tabs;
        const result =
          tab.tab === "public"
            ? await tabs.public.get({ fetch: { signal: deadline } })
            : await tabs({ tab: tab.tab }).get(as(tab.token, deadline));
        if (result.error) return mapped(result.error, tab.tab === "public" ? PUBLIC_TAB : ROLE_TAB);
        if (!result.data.cards.every((card) => card.kind !== "text" || card.text.trim() !== ""))
          throw new AppError("service.unavailable");
        return { ok: true as const, cards: result.data.cards };
      }),

    /** Founds a community with the member as its founder; `name` is its address's first label. */
    foundCommunity: (token: string, community: Api["communities"]["post"]["body"], deadline: AbortSignal) =>
      answer(
        () => api.communities.post(community, as(token, deadline)),
        COMMUNITY,
        (data) => ({ did: data.did, handle: data.handle }),
      ),

    /** Changes how people join a community, for a member whose roles let them change its settings. */
    setCommunityJoinPolicy: (token: string, actor: string, joinPolicy: JoinPolicy, deadline: AbortSignal) =>
      answer(() => api.communities({ actor }).patch({ joinPolicy }, as(token, deadline)), SETTINGS),

    /** A community's avatar, null for none, with the version (`cid`) a change to it names. */
    communityAvatar: (token: string, actor: string, deadline: AbortSignal) =>
      answer(
        () => api.communities({ actor }).avatar.get(as(token, deadline)),
        SETTINGS,
        (data) => ({ avatar: data.avatar ?? null, cid: data.cid }),
      ),

    /**
     * Makes the member's picture draft (POST /me/images) a community's avatar, or takes its avatar away (null), for a
     * member whose roles let them change its settings. `cid` is the version it was chosen over: a community changed since
     * is `profile.conflict`.
     */
    setCommunityAvatar: (
      token: string,
      actor: string,
      { draft, cid }: { readonly draft: string | null; readonly cid: string },
      deadline: AbortSignal,
    ) =>
      answer(() => {
        const avatar = api.communities({ actor }).avatar;
        return draft === null
          ? avatar.delete({}, { ...as(token, deadline), query: { cid } })
          : avatar.put({ draft, cid }, as(token, deadline));
      }, AVATAR),

    /** Replaces a community's join form, for a member whose roles let them write its Public space. */
    saveCommunityJoinForm: (token: string, actor: string, form: JoinForm, deadline: AbortSignal) =>
      answer(() => api.communities({ actor })["join-form"].put(form, as(token, deadline)), JOIN_FORM_EDIT),

    /**
     * Asks to join a community that approves members, with its join form's questions as the member saw them and an
     * answer to each: a form that asks others by now is `community.questions_changed`.
     */
    askToJoinCommunity: (
      token: string,
      actor: string,
      { questions, answers }: { readonly questions: readonly string[]; readonly answers: readonly string[] },
      deadline: AbortSignal,
    ) =>
      answer(
        () =>
          api.me.communities({ actor }).put({ questions: [...questions], answers: [...answers] }, as(token, deadline)),
        MEMBER,
        ({ did: _did, ...standing }) => ({ standing }),
      ),

    /** Where the member stands with a community; `join` asks to join it first, `leave` leaves it or withdraws the ask. */
    communityStanding: (token: string, actor: string, change: "read" | "join", deadline: AbortSignal) =>
      answer(
        () => {
          const route = api.me.communities({ actor });
          return change === "join" ? route.put(undefined, as(token, deadline)) : route.get(as(token, deadline));
        },
        MEMBER,
        ({ did: _did, ...standing }) => ({ standing }),
      ),

    leaveCommunity: (token: string, actor: string, deadline: AbortSignal) =>
      answer(() => api.me.communities({ actor }).delete(undefined, as(token, deadline)), MEMBER),

    /** Lets someone who asked to join a community in, or turns them down, for a member whose roles admit people. */
    answerJoinRequest: (token: string, actor: string, requester: string, admit: boolean, deadline: AbortSignal) =>
      answer(() => {
        const community = api.communities({ actor });
        return admit
          ? community.members({ did: requester }).put(undefined, as(token, deadline))
          : community.requests({ did: requester }).delete(undefined, as(token, deadline));
      }, ANSWER),

    /** Saves a community tab as `saveDocuments` saves the member's own page, written as the group. */
    saveCommunityTab: (
      token: string,
      actor: string,
      tab: CommunityTab,
      documents: readonly DocumentDraft[],
      deadline: AbortSignal,
    ) =>
      answer(
        () =>
          api
            .communities({ actor })
            .tabs({ tab })
            .documents.patch({ documents: documents.map(documentBody) }, as(token, deadline)),
        TAB_EDIT,
        (data) => ({ save: data }),
      ),
  };
}
