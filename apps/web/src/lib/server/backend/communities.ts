import type { RoleTab } from "../../community-tabs.ts";
import type { CommunityTab } from "../../community-tabs.ts";
import { isOwnedKind } from "../../card-board/cards.ts";
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { AccountWrites } from "../accounts/index.ts";
import { documentBody } from "./cards.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, codeOf, type CodesOf, mapped } from "./responses.ts";

const COMMUNITY = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "community.sign_in_again",
  forbidden: "profile.forbidden",
  not_allowed: "community.not_allowed",
  handle_taken: "community.handle_taken",
  name_reserved: "community.name_reserved",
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
  session_ended: "login.session_ended",
  scope_missing: "community.tab_sign_in_again",
  forbidden: "community.not_an_editor",
  not_found: "http.not_found",
  join_closed: "community.unreachable",
  last_admin: "community.unreachable",
  invalid_request: "community.card_invalid",
  failed: "community.unreachable",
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
  session_ended: "login.session_ended",
  scope_missing: "community.renew_sign_in",
  forbidden: "community.members_hidden",
  not_found: "http.not_found",
  join_closed: "community.join_closed",
  last_admin: "community.last_admin",
  answers_needed: "community.answers_needed",
  invalid_request: "http.not_found",
  failed: "community.unreachable",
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
} as const satisfies Record<
  CodesOf<Api["communities"][":actor"]["avatar"]["put"] | Api["communities"][":actor"]["avatar"]["delete"]>,
  ErrorCode
>;

const JOIN_FORM_EDIT = {
  ...TAB_EDIT,
  forbidden: "community.settings_forbidden",
  invalid_request: "community.join_form_invalid",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["join-form"]["put"]>, ErrorCode>;

export function createCommunities(client: BackendClient) {
  const { api, as } = client;
  const writes: Pick<
    AccountWrites,
    | "foundCommunity"
    | "setCommunityJoinPolicy"
    | "setCommunityAvatar"
    | "saveCommunityJoinForm"
    | "askToJoinCommunity"
    | "communityStanding"
    | "leaveCommunity"
    | "answerJoinRequest"
    | "saveCommunityTab"
  > = {
    foundCommunity: (token, community, deadline) =>
      call(async () => {
        const result = await api.communities.post(community, as(token, deadline));
        if (result.error) return mapped(result.error, COMMUNITY);
        return { ok: true, did: result.data.did, handle: result.data.handle };
      }),

    setCommunityJoinPolicy: (token, actor, joinPolicy, deadline) =>
      call(async () => {
        const result = await api.communities({ actor }).patch({ joinPolicy }, as(token, deadline));
        if (result.error) return mapped(result.error, SETTINGS);
        return { ok: true };
      }),

    setCommunityAvatar: (token, actor, draft, deadline) =>
      call(async () => {
        const avatar = api.communities({ actor }).avatar;
        const result =
          draft === null
            ? await avatar.delete(undefined, as(token, deadline))
            : await avatar.put({ draft }, as(token, deadline));
        if (result.error) return mapped(result.error, AVATAR);
        return { ok: true };
      }),

    saveCommunityJoinForm: (token, actor, form, deadline) =>
      call(async () => {
        const body = { rules: form.rules.map((rule) => ({ ...rule })), questions: [...form.questions] };
        const result = await api.communities({ actor })["join-form"].put(body, as(token, deadline));
        if (result.error) return mapped(result.error, JOIN_FORM_EDIT);
        return { ok: true };
      }),

    askToJoinCommunity: (token, actor, answers, deadline) =>
      call(async () => {
        const result = await api.me.communities({ actor }).put({ answers: [...answers] }, as(token, deadline));
        if (result.error) return mapped(result.error, MEMBER);
        const { did: _did, ...standing } = result.data;
        return { ok: true, standing };
      }),

    communityStanding: (token, actor, change, deadline) =>
      call(async () => {
        const route = api.me.communities({ actor });
        const result =
          change === "join" ? await route.put(undefined, as(token, deadline)) : await route.get(as(token, deadline));
        if (result.error) return mapped(result.error, MEMBER);
        const { did: _did, ...standing } = result.data;
        return { ok: true, standing };
      }),

    leaveCommunity: (token, actor, deadline) =>
      call(async () => {
        const result = await api.me.communities({ actor }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, MEMBER);
        return { ok: true };
      }),

    answerJoinRequest: (token, actor, requester, admit, deadline) =>
      call(async () => {
        const community = api.communities({ actor });
        const result = admit
          ? await community.members({ did: requester }).put(undefined, as(token, deadline))
          : await community.requests({ did: requester }).delete(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, ANSWER);
        return { ok: true };
      }),

    saveCommunityTab: (token, actor, tab, documents, deadline) =>
      call(async () => {
        const result = await api
          .communities({ actor })
          .tabs({ tab })
          .documents.patch({ documents: documents.map(documentBody) }, as(token, deadline));
        if (result.error) return mapped(result.error, TAB_EDIT);
        return { ok: true, save: result.data };
      }),
  };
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
        (data) => ({ communities: data.data }),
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

    /** A community's members, for a member the group host lets read them. */
    communityMembers: (token: string, actor: string, deadline: AbortSignal) =>
      answer(
        () => api.communities({ actor }).members.get(as(token, deadline)),
        MEMBER,
        (data) => ({ members: data.data }),
      ),

    /** A community's activity, newest first, fifty at a time, for a member the group host lets read its members. */
    communityActivity: (token: string, actor: string, cursor: string | undefined, deadline: AbortSignal) =>
      answer(
        () =>
          api
            .communities({ actor })
            .activity.get({ ...as(token, deadline), query: cursor === undefined ? {} : { cursor } }),
        MEMBER,
        ({ data, cursor: next }) => ({ entries: data, ...(next === undefined ? {} : { cursor: next }) }),
      ),

    /** A community tab's cards with the keys a save names them by, for a member who may edit the tab as the group. */
    communityTabCards: (token: string, actor: string, tab: CommunityTab, deadline: AbortSignal) =>
      call(async () => {
        const result = await api.communities({ actor }).tabs({ tab }).documents.get(as(token, deadline));
        if (result.error) return mapped(result.error, TAB_EDIT);
        const { cards } = result.data;
        if (!cards.every((card) => isOwnedKind(card.kind) && card.rkey !== "" && card.cid !== ""))
          throw new AppError("service.unavailable");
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
    ...writes,
  };
}
