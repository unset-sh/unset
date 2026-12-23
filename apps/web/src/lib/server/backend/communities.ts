import { isOwnedKind } from "../../card-board/cards.ts";
import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { Accounts } from "../accounts/index.ts";
import { documentBody } from "./cards.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, codeOf, type CodesOf, mapped } from "./responses.ts";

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
  busy: "page.busy",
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
  conflict: "profile.conflict",
} as const satisfies Record<
  CodesOf<Api["communities"][":actor"]["avatar"]["put"] | Api["communities"][":actor"]["avatar"]["delete"]>,
  ErrorCode
>;

const JOIN_FORM_EDIT = {
  ...TAB_EDIT,
  forbidden: "community.settings_forbidden",
  invalid_request: "community.join_form_invalid",
} as const satisfies Record<CodesOf<Api["communities"][":actor"]["join-form"]["put"]>, ErrorCode>;

type CommunityPort = Pick<
  Accounts,
  | "foundCommunity"
  | "setCommunityJoinPolicy"
  | "communityAvatar"
  | "setCommunityAvatar"
  | "communityJoinForm"
  | "saveCommunityJoinForm"
  | "askToJoinCommunity"
  | "community"
  | "listedCommunities"
  | "myCommunities"
  | "communityStanding"
  | "leaveCommunity"
  | "communityHandleDomain"
  | "answerJoinRequest"
  | "communityMembers"
  | "communityActivity"
  | "communityTab"
  | "communityTabCards"
  | "communityTabPictures"
  | "saveCommunityTab"
>;

export function createCommunities(client: BackendClient): CommunityPort {
  const { api, as } = client;
  return {
    community: (actor, deadline) =>
      call(async () => {
        const result = await api.communities({ actor }).get({ fetch: { signal: deadline } });
        if (result.error) return mapped(result.error, READ);
        return { ok: true, community: result.data };
      }),
    listedCommunities: (deadline) =>
      call(async () => {
        const result = await api.communities.get({ fetch: { signal: deadline } });
        if (result.error) {
          if (codeOf(result.error) === "communities_unavailable") return { ok: true, communities: [] };
          return mapped(result.error, LISTED);
        }
        return { ok: true, communities: result.data.data };
      }),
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
    communityAvatar: (token, actor, deadline) =>
      call(async () => {
        const result = await api.communities({ actor }).avatar.get(as(token, deadline));
        if (result.error) return mapped(result.error, SETTINGS);
        return { ok: true, avatar: result.data.avatar ?? null, cid: result.data.cid };
      }),
    setCommunityAvatar: (token, actor, { draft, cid }, deadline) =>
      call(async () => {
        const avatar = api.communities({ actor }).avatar;
        const result =
          draft === null
            ? await avatar.delete({}, { ...as(token, deadline), query: { cid } })
            : await avatar.put({ draft, cid }, as(token, deadline));
        if (result.error) return mapped(result.error, AVATAR);
        return { ok: true };
      }),
    communityJoinForm: (actor, deadline) =>
      call(async () => {
        const result = await api.communities({ actor })["join-form"].get({ fetch: { signal: deadline } });
        if (result.error) return mapped(result.error, PUBLIC_TAB);
        return { ok: true, form: result.data };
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
    myCommunities: (token, deadline) =>
      call(async () => {
        const result = await api.me.communities.get(as(token, deadline));
        if (result.error) return mapped(result.error, MEMBER);
        return { ok: true, communities: result.data.data };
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
    communityHandleDomain: (deadline) =>
      call(async () => {
        const result = await api.communities["handle-domain"].get({ fetch: { signal: deadline } });
        if (result.error) return mapped(result.error, PUBLIC_TAB);
        return { ok: true, domain: result.data.domain };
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
    communityMembers: (token, actor, deadline) =>
      call(async () => {
        const result = await api.communities({ actor }).members.get(as(token, deadline));
        if (result.error) return mapped(result.error, MEMBER);
        return { ok: true, members: result.data.data };
      }),
    communityActivity: (token, actor, cursor, deadline) =>
      call(async () => {
        const result = await api
          .communities({ actor })
          .activity.get({ ...as(token, deadline), query: cursor === undefined ? {} : { cursor } });
        if (result.error) return mapped(result.error, MEMBER);
        return {
          ok: true,
          entries: result.data.data,
          ...(result.data.cursor === undefined ? {} : { cursor: result.data.cursor }),
        };
      }),
    communityTabCards: (token, actor, tab, deadline) =>
      call(async () => {
        const result = await api.communities({ actor }).tabs({ tab }).documents.get(as(token, deadline));
        if (result.error) return mapped(result.error, TAB_EDIT);
        const { cards } = result.data;
        if (!cards.every((card) => isOwnedKind(card.kind) && card.rkey !== "" && card.cid !== ""))
          throw new AppError("service.unavailable");
        return { ok: true, cards };
      }),
    communityTabPictures: (token, actor, tab, deadline) =>
      call(async () => {
        const result = await api.communities({ actor }).tabs({ tab }).pictures.get(as(token, deadline));
        if (result.error) return mapped(result.error, TAB_EDIT);
        return { ok: true, did: result.data.did, pictures: result.data.data };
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
    communityTab: (actor, tab, deadline) =>
      call(async () => {
        const tabs = api.communities({ actor }).tabs;
        const result =
          tab.tab === "public"
            ? await tabs.public.get({ fetch: { signal: deadline } })
            : await tabs({ tab: tab.tab }).get(as(tab.token, deadline));
        if (result.error) return mapped(result.error, tab.tab === "public" ? PUBLIC_TAB : ROLE_TAB);
        if (!result.data.cards.every((card) => card.kind !== "text" || card.text.trim() !== ""))
          throw new AppError("service.unavailable");
        return { ok: true, cards: result.data.cards };
      }),
  };
}
