import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { Accounts, ProfileField, SearchField } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, fieldOf, mapped } from "./responses.ts";

type ProfileMethods =
  | "publicProfile"
  | "profile"
  | "editProfile"
  | "visibility"
  | "setVisibility"
  | "preferences"
  | "setPreferences"
  | "style"
  | "setStyle"
  | "searchChoices"
  | "setSearchChoices"
  | "listedMembers";

type ProfileCodes = CodesOf<Api["me"]["profile"]["get"] | Api["me"]["profile"]["patch"]>;
type PublicProfileCodes = CodesOf<Api["users"][":actor"]["profile"]["get"]>;
type SearchChoiceCodes = CodesOf<Api["me"]["discoverability"]["get"] | Api["me"]["discoverability"]["put"]>;
type ListingCodes = CodesOf<Api["discoverable-profiles"]["get"]>;
type PageCodes = CodesOf<Api["me"]["page"]["get"] | Api["me"]["page"]["patch"]>;
type PreferencesCodes = CodesOf<Api["me"]["preferences"]["get"] | Api["me"]["preferences"]["patch"]>;
type StyleCodes = CodesOf<Api["me"]["style"]["get"] | Api["me"]["style"]["patch"]>;

const PROFILE = {
  session_ended: "login.session_ended",
  no_session: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  busy: "page.busy",
  pds_unreachable: "profile.pds_unavailable",
  failed: "profile.pds_unavailable",
  text_invalid: "profile.invalid",
  text_too_long: "profile.too_long",
  name_reserved: "profile.name_reserved",
  invalid_request: "profile.invalid",
  conflict: "profile.conflict",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  // A chosen avatar's draft expired, or the draft store did not answer: upload it again.
  image_draft_missing: "picture.unavailable",
  image_too_large: "picture.too_large",
  drafts_unavailable: "picture.unavailable",
} as const satisfies Record<ProfileCodes, ErrorCode>;
const PUBLIC_PROFILE = {
  not_found: "http.not_found",
  authorization_unavailable: "service.unavailable",
  pds_unreachable: "service.unavailable",
  failed: "service.unavailable",
  invalid_request: "http.not_found",
} as const satisfies Record<PublicProfileCodes, ErrorCode>;
const PAGE = {
  session_ended: "login.session_ended",
  no_session: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  forbidden: "profile.forbidden",
  conflict: "privacy.conflict",
  record_invalid: "profile.invalid",
  invalid_request: "profile.invalid",
  busy: "page.busy",
  pds_unreachable: "privacy.unavailable",
  failed: "privacy.unavailable",
  authorization_unavailable: "privacy.unavailable",
} as const satisfies Record<PageCodes, ErrorCode>;
const PREFERENCES = {
  session_ended: "login.session_ended",
  no_session: "login.session_ended",
  scope_missing: "privacy.sign_in_again",
  forbidden: "profile.forbidden",
  invalid_request: "profile.invalid",
  pds_unreachable: "privacy.unavailable",
  failed: "privacy.unavailable",
  authorization_unavailable: "privacy.unavailable",
} as const satisfies Record<PreferencesCodes, ErrorCode>;
const STYLE = {
  session_ended: "login.session_ended",
  no_session: "login.session_ended",
  scope_missing: "style.sign_in_again",
  forbidden: "profile.forbidden",
  invalid_request: "prefs.invalid",
  conflict: "style.conflict",
  pds_unreachable: "style.unavailable",
  failed: "style.unavailable",
  authorization_unavailable: "service.unavailable",
} as const satisfies Record<StyleCodes, ErrorCode>;
const SEARCH_CHOICES = {
  no_session: "login.session_ended",
  forbidden: "profile.forbidden",
  // Turning a listing on records the page's level first; that failed and nothing was saved.
  authorization_unavailable: "discoverability.unavailable",
  text_invalid: "profile.invalid",
  text_too_long: "profile.too_long",
  invalid_request: "profile.invalid",
  failed: "discoverability.unavailable",
} as const satisfies Record<SearchChoiceCodes, ErrorCode>;
/** Every listing refusal leaves robots.txt and the sitemap unbuilt: the routes answer 503. */
const LISTING = {
  invalid_request: "service.unavailable",
  failed: "service.unavailable",
} as const satisfies Record<ListingCodes, ErrorCode>;
const FIELDS: ReadonlySet<string> = new Set<ProfileField>(["displayName", "description"]);
const SEARCH_FIELDS: ReadonlySet<string> = new Set<SearchField>(["title", "description"]);

export function createProfile(client: BackendClient): Pick<Accounts, ProfileMethods> {
  const { api, as } = client;

  return {
    publicProfile: (actor, deadline, token, previewAs) =>
      call(async () => {
        const query = previewAs === undefined ? {} : { as: previewAs };
        const result = await api
          .users({ actor })
          .profile.get(
            token === undefined ? { query, fetch: { signal: deadline } } : { query, ...as(token, deadline) },
          );
        if (result.error) return mapped(result.error, PUBLIC_PROFILE);
        const { cards, restricted, unpublished, search, style, ...profile } = result.data;
        if (!cards.every((card) => card.kind !== "text" || card.text.trim() !== "")) {
          throw new AppError("service.unavailable");
        }
        return {
          ok: true,
          profile,
          cards,
          search,
          style,
          ...(restricted === true ? { restricted } : {}),
          ...(unpublished === true ? { unpublished } : {}),
        };
      }),

    profile: (token, deadline) =>
      call(async () => {
        const result = await api.me.profile.get(as(token, deadline));
        if (result.error) return mapped(result.error, PROFILE);
        return { ok: true, profile: result.data };
      }),

    editProfile: (token, edit, deadline) =>
      call(async () => {
        const result = await api.me.profile.patch(edit, as(token, deadline));
        if (result.error) {
          const refused = mapped(result.error, PROFILE);
          const field = fieldOf<ProfileField>(result.error, FIELDS);
          return field === null ? refused : { ...refused, field };
        }
        return { ok: true, profile: result.data };
      }),

    visibility: (token, deadline) =>
      call(async () => {
        const result = await api.me.page.get(as(token, deadline));
        if (result.error) return mapped(result.error, PAGE);
        const { visibility, chosen, unfinished } = result.data;
        return {
          ok: true,
          visibility,
          ...(chosen === undefined ? {} : { chosen }),
          ...(unfinished === undefined ? {} : { unfinished }),
        };
      }),

    setVisibility: (token, visibility, deadline) =>
      call(async () => {
        const result = await api.me.page.patch({ visibility }, as(token, deadline));
        if (result.error) return mapped(result.error, PAGE);
        return {
          ok: true,
          visibility: result.data.visibility,
          ...(result.data.unmoved === undefined ? {} : { unmoved: result.data.unmoved }),
          ...(result.data.unfinished === undefined ? {} : { unfinished: result.data.unfinished }),
          ...(result.data.late === undefined ? {} : { late: result.data.late }),
        };
      }),

    preferences: (token, deadline) =>
      call(async () => {
        const result = await api.me.preferences.get(as(token, deadline));
        if (result.error) return mapped(result.error, PREFERENCES);
        return { ok: true, preferences: result.data };
      }),

    setPreferences: (token, edit, deadline) =>
      call(async () => {
        const result = await api.me.preferences.patch(edit, as(token, deadline));
        if (result.error) return mapped(result.error, PREFERENCES);
        return { ok: true, preferences: result.data };
      }),

    style: (token, deadline) =>
      call(async () => {
        const result = await api.me.style.get(as(token, deadline));
        if (result.error) return mapped(result.error, STYLE);
        return { ok: true, style: result.data };
      }),

    setStyle: (token, edit, deadline) =>
      call(async () => {
        const result = await api.me.style.patch(edit, as(token, deadline));
        if (result.error) return mapped(result.error, STYLE);
        return { ok: true, style: result.data };
      }),

    searchChoices: (token, deadline) =>
      call(async () => {
        const result = await api.me.discoverability.get(as(token, deadline));
        if (result.error) return mapped(result.error, SEARCH_CHOICES);
        return { ok: true, choices: result.data };
      }),

    setSearchChoices: (token, choices, deadline) =>
      call(async () => {
        const result = await api.me.discoverability.put({ ...choices }, as(token, deadline));
        if (result.error) {
          const refused = mapped(result.error, SEARCH_CHOICES);
          const field = fieldOf<SearchField>(result.error, SEARCH_FIELDS);
          return field === null ? refused : { ...refused, field };
        }
        return { ok: true, choices: result.data };
      }),

    listedMembers: (kind, deadline) =>
      call(async () => {
        const result = await api["discoverable-profiles"].get({ query: { for: kind }, fetch: { signal: deadline } });
        if (result.error) {
          // Every refusal is mapped (LISTING) so a new code fails the type check; each one is a list web cannot use.
          const refused = mapped(result.error, LISTING);
          throw new AppError(refused.code);
        }
        return result.data.data.map((member) => ({ ...member }));
      }),
  };
}
