import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { ListingKind, PreviewAudience, ProfileField, SearchField, Visibility } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { answer, call, type CodesOf, fieldOf, mapped } from "./responses.ts";

type ProfileCodes = CodesOf<Api["me"]["profile"]["get"] | Api["me"]["profile"]["patch"]>;
type PublicProfileCodes = CodesOf<Api["users"][":actor"]["profile"]["get"]>;
type SearchChoiceCodes = CodesOf<Api["me"]["discoverability"]["get"] | Api["me"]["discoverability"]["put"]>;
type ListingCodes = CodesOf<Api["discoverable-profiles"]["get"]>;
type PageCodes = CodesOf<Api["me"]["page"]["get"] | Api["me"]["page"]["patch"]>;
type PreferencesCodes = CodesOf<Api["me"]["preferences"]["get"] | Api["me"]["preferences"]["patch"]>;
type StyleCodes = CodesOf<Api["me"]["style"]["get"] | Api["me"]["style"]["patch"]>;

const PROFILE = {
  session_ended: "login.reconnect",
  no_session: "login.session_ended",
  scope_missing: "login.scope_insufficient",
  busy: "page.busy",
  pds_unreachable: "profile.pds_unavailable",
  failed: "profile.pds_unavailable",
  text_invalid: "profile.invalid",
  text_too_long: "profile.too_long",
  content_refused: "profile.text_refused",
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
  session_ended: "login.reconnect",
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
  outcome_unknown: "http.outcome_unknown",
} as const satisfies Record<PageCodes, ErrorCode>;
const PREFERENCES = {
  busy: "privacy.unavailable",
  session_ended: "login.reconnect",
  no_session: "login.session_ended",
  scope_missing: "privacy.sign_in_again",
  forbidden: "profile.forbidden",
  conflict: "prefs.conflict",
  invalid_request: "profile.invalid",
  pds_unreachable: "privacy.unavailable",
  failed: "privacy.unavailable",
  authorization_unavailable: "privacy.unavailable",
} as const satisfies Record<PreferencesCodes, ErrorCode>;
const STYLE = {
  session_ended: "login.reconnect",
  no_session: "login.session_ended",
  scope_missing: "style.sign_in_again",
  forbidden: "profile.forbidden",
  invalid_request: "prefs.invalid",
  conflict: "style.conflict",
  no_page: "style.no_page",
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
  content_refused: "profile.text_refused",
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

export function createProfile(client: BackendClient) {
  const { api, as } = client;
  return {
    /**
     * A public profile for a DID or handle, and the cards the viewer may see that web can draw, in page order. `token`:
     * the viewer's session, so the API shows them the private cards they may see; none reads as a visitor. `previewAs`:
     * the page as that audience reads it, for its owner; the API ignores it for anyone else.
     */
    publicProfile: (actor: string, deadline: AbortSignal, token?: string, previewAs?: PreviewAudience) =>
      call(async () => {
        const query = previewAs === undefined ? {} : { as: previewAs };
        const result = await api
          .users({ actor })
          .profile.get(
            token === undefined ? { query, fetch: { signal: deadline } } : { query, ...as(token, deadline) },
          );
        if (result.error) return mapped(result.error, PUBLIC_PROFILE);
        const { cards, restricted, unpublished, leftOut, search, style, address, ...profile } = result.data;
        if (!cards.every((card) => card.kind !== "text" || card.text.trim() !== "")) {
          throw new AppError("service.unavailable");
        }
        return {
          ok: true as const,
          profile,
          cards,
          search,
          style,
          ...(restricted === true ? { restricted } : {}),
          ...(unpublished === true ? { unpublished } : {}),
          ...(leftOut === undefined ? {} : { leftOut }),
          ...(address === undefined ? {} : { address }),
        };
      }),

    profile: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.profile.get(as(token, deadline)),
        PROFILE,
        (data) => ({ profile: data }),
      ),

    /** Who sees the member's profile, as their main page chooses it. `unfinished`: as a card's (OwnedCard). */
    visibility: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.page.get(as(token, deadline)),
        PAGE,
        (data) => data,
      ),

    preferences: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.preferences.get(as(token, deadline)),
        PREFERENCES,
        (data) => ({ preferences: data }),
      ),

    /** The look the member chose for their pages; no choice reads as `default`. */
    style: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.style.get(as(token, deadline)),
        STYLE,
        (data) => ({ style: data }),
      ),

    /** The member's Search and AI choices; both off until they turn one on. */
    searchChoices: (token: string, deadline: AbortSignal) =>
      answer(
        () => api.me.discoverability.get(as(token, deadline)),
        SEARCH_CHOICES,
        (data) => ({ choices: data }),
      ),

    /**
     * The members whose page is public and who turned `kind` on, capped by the API. No session. Throws an AppError when
     * the list cannot be had, so a caller never mistakes a failure for nobody.
     */
    listedMembers: (kind: ListingKind, deadline: AbortSignal) =>
      call(async () => {
        const result = await api["discoverable-profiles"].get({ query: { for: kind }, fetch: { signal: deadline } });
        if (result.error) {
          // Every refusal is mapped (LISTING) so a new code fails the type check; each one is a list web cannot use.
          const refused = mapped(result.error, LISTING);
          throw new AppError(refused.code);
        }
        if (!Array.isArray(result.data?.data)) throw new AppError("service.unavailable");
        return result.data.data;
      }),

    /** `cid` is the version the edit was chosen over: a profile changed since is `profile.conflict`. */
    editProfile: (token: string, edit: Api["me"]["profile"]["patch"]["body"], deadline: AbortSignal) =>
      call(async () => {
        const result = await api.me.profile.patch(edit, as(token, deadline));
        if (result.error) {
          const refused = mapped(result.error, PROFILE);
          const field = fieldOf<ProfileField>(result.error, FIELDS);
          return field === null ? refused : { ...refused, field };
        }
        return { ok: true as const, profile: result.data };
      }),

    /**
     * `unmoved`: cards that could not be moved to match the new level yet; choosing again retries. `late`: the choice is
     * saved, and those it lets in may get some cards a little later, without the member doing anything.
     */
    setVisibility: (token: string, visibility: Visibility, deadline: AbortSignal) =>
      answer(
        () => api.me.page.patch({ visibility }, as(token, deadline)),
        PAGE,
        (data) => data,
      ),

    /** Sets the preferences given and keeps the rest; answers them all as stored. */
    setPreferences: (token: string, edit: Api["me"]["preferences"]["patch"]["body"], deadline: AbortSignal) =>
      answer(
        () => api.me.preferences.patch(edit, as(token, deadline)),
        PREFERENCES,
        (data) => ({ preferences: data }),
      ),

    /**
     * Sets the fields given and keeps the other; answers the look as saved. `cid` is the version the edit was chosen over:
     * a look changed since is `style.conflict`.
     */
    setStyle: (token: string, edit: Api["me"]["style"]["patch"]["body"], deadline: AbortSignal) =>
      answer(
        () => api.me.style.patch(edit, as(token, deadline)),
        STYLE,
        (data) => ({ style: data }),
      ),

    /** Replaces them; a refused text names its `field`. */
    setSearchChoices: (token: string, choices: Api["me"]["discoverability"]["put"]["body"], deadline: AbortSignal) =>
      call(async () => {
        const result = await api.me.discoverability.put(choices, as(token, deadline));
        if (result.error) {
          const refused = mapped(result.error, SEARCH_CHOICES);
          const field = fieldOf<SearchField>(result.error, SEARCH_FIELDS);
          return field === null ? refused : { ...refused, field };
        }
        return { ok: true as const, choices: result.data };
      }),
  };
}
