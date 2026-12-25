// The one error-code catalog. Only these codes ever reach a URL, a response or a log.

type Status = 400 | 401 | 403 | 404 | 405 | 409 | 413 | 415 | 421 | 422 | 429 | 500 | 503;

/** Every error code, `area.reason` in lowercase ASCII, with its HTTP status and whether a page may show it. A non-public code never appears in a URL or response body. */
export const ERROR_CODES = {
  "http.bad_request": { status: 400, public: true },
  "http.not_found": { status: 404, public: true },
  "http.method_not_allowed": { status: 405, public: true },
  "http.unsupported_media_type": { status: 415, public: true },
  "http.payload_too_large": { status: 413, public: true },
  "http.misdirected": { status: 421, public: true },
  "http.rate_limited": { status: 429, public: true },
  "http.deadline": { status: 503, public: true },
  "http.outcome_unknown": { status: 503, public: true },
  "http.page_outdated": { status: 409, public: true },
  "csrf.denied": { status: 403, public: true },
  "login.attempt_missing": { status: 403, public: true },
  "internal.error": { status: 500, public: true },
  "service.unavailable": { status: 503, public: true },
  "config.invalid": { status: 500, public: false },
  // Sign-in, sign-out and the profile.
  "login.handle_invalid": { status: 400, public: true },
  "login.handle_not_found": { status: 404, public: true },
  "login.handle_unverified": { status: 400, public: true },
  "login.identity_unavailable": { status: 503, public: true },
  "login.pds_unreachable": { status: 503, public: true },
  "login.failed": { status: 500, public: true },
  "login.sign_up_closed": { status: 404, public: true },
  "login.expired": { status: 400, public: true },
  "login.state_mismatch": { status: 400, public: true },
  "login.consent_denied": { status: 403, public: true },
  "login.scope_insufficient": { status: 403, public: true },
  "login.spaces_unsupported": { status: 403, public: true },
  "login.account_mismatch": { status: 403, public: true },
  "login.deleting": { status: 403, public: true },
  /** The browser is signed in as someone else, who signs out first (routes/login shows how). */
  "login.other_account": { status: 403, public: true },
  /** The browser was signed in, in another tab, while this start was on its way. */
  "login.already_signed_in": { status: 403, public: true },
  /** The browser started another sign-in after this one, which only that one can finish. */
  "login.replaced": { status: 403, public: true },
  "login.session_ended": { status: 401, public: true },
  "login.unfinished": { status: 401, public: true },
  /** Signed in here, but the member's own server ended unset's access (routes/login/reconnect). */
  "login.reconnect": { status: 401, public: true },
  "logout.failed": { status: 503, public: true },
  /** The member's sign-in server did not answer whether their email is confirmed (POST /me/email/check). */
  "email.unavailable": { status: 503, public: true },
  "prefs.invalid": { status: 400, public: true },
  /** The same choice was changed elsewhere while this one was saved (PATCH /me/preferences `conflict`). */
  "prefs.conflict": { status: 409, public: true },
  "profile.invalid": { status: 400, public: true },
  "profile.too_long": { status: 400, public: true },
  /** The automatic text checks refused what was written, on a profile, in search or in a community; it does not say why. */
  "profile.text_refused": { status: 400, public: true },
  "profile.name_reserved": { status: 400, public: true },
  "profile.conflict": { status: 409, public: true },
  "profile.page_gone": { status: 409, public: true },
  "profile.forbidden": { status: 403, public: true },
  "profile.pds_unavailable": { status: 503, public: true },
  /** The member signed in before the page could ask for pictures, or may not read their private cards (/me/page/documents `scope_missing`). */
  "profile.sign_in_again": { status: 403, public: true },
  // Adding a picture (POST /me/images).
  "picture.off": { status: 403, public: true },
  "picture.forbidden": { status: 403, public: true },
  "picture.too_large": { status: 413, public: true },
  "picture.unsupported": { status: 422, public: true },
  "picture.animated": { status: 422, public: true },
  "picture.unreadable": { status: 422, public: true },
  "picture.too_detailed": { status: 422, public: true },
  /** The picture check (backend modules/image/upload.ts PictureCheck) refused it. */
  "picture.refused": { status: 422, public: true },
  "picture.too_many": { status: 429, public: true },
  "picture.new_member_limit": { status: 429, public: true },
  "picture.busy": { status: 503, public: true },
  /** Web holds as many pictures as it takes at once (images/limits.ts MAX_IN_FLIGHT), and none made room in time. */
  "picture.crowded": { status: 503, public: true },
  /** The picture came too slowly while someone waited for its place (images/upload-places.ts). */
  "picture.too_slow": { status: 503, public: true },
  "picture.unavailable": { status: 503, public: true },
  // The member's pictures page (/me/pictures).
  "pictures.unavailable": { status: 503, public: true },
  "pictures.not_found": { status: 404, public: true },
  "pictures.changed": { status: 409, public: true },
  /** Another change to the same page, a community's tab included, kept its turn (the page's lease in the API); nothing was changed. */
  "page.busy": { status: 503, public: true },
  // Who sees the profile (Settings › Privacy).
  "privacy.conflict": { status: 409, public: true },
  "privacy.unavailable": { status: 503, public: true },
  /** The member signed in before unset.sh asked for their private space (GET/PATCH /me/preferences `scope_missing`). */
  "privacy.sign_in_again": { status: 403, public: true },
  // The look of a member's pages (GET and PATCH /me/style).
  "style.conflict": { status: 409, public: true },
  /** The member has no page now, and a look is saved in it (PATCH /me/style `no_page`). */
  "style.no_page": { status: 409, public: true },
  "style.unavailable": { status: 503, public: true },
  /** The member signed in before unset.sh asked to write their look (PATCH /me/style `scope_missing`). */
  "style.sign_in_again": { status: 403, public: true },
  // Search and AI (Settings › Privacy).
  "discoverability.unavailable": { status: 503, public: true },
  // Follow and friend requests, and the inbox they arrive in.
  "graph.sign_in_again": { status: 403, public: true },
  "graph.inbox_missing": { status: 409, public: true },
  "graph.blocked": { status: 403, public: true },
  "graph.requests_closed": { status: 403, public: true },
  "graph.new_member_limit": { status: 429, public: true },
  "graph.chosen_full": { status: 409, public: true },
  "graph.already_friends": { status: 409, public: true },
  "graph.friendship_changed": { status: 409, public: true },
  "graph.unavailable": { status: 503, public: true },
  // Bookmarks: pages, communities and cards a member saved.
  "bookmarks.full": { status: 409, public: true },
  "bookmarks.changed": { status: 409, public: true },
  "bookmarks.unavailable": { status: 503, public: true },
  // Reading an article's page for its card.
  "link.unreadable": { status: 422, public: true },
  "link.unavailable": { status: 503, public: true },
  "link.busy": { status: 503, public: true },
  // Reporting an account to unset's moderators.
  "report.sign_in_again": { status: 403, public: true },
  "report.unavailable": { status: 503, public: true },
  "report.refused": { status: 422, public: true },
  // Founding a community.
  "community.handle_taken": { status: 409, public: true },
  "community.name_reserved": { status: 400, public: true },
  "community.not_allowed": { status: 403, public: true },
  "community.new_member_limit": { status: 403, public: true },
  "community.sign_in_again": { status: 403, public: true },
  "community.unavailable": { status: 503, public: true },
  "community.incomplete": { status: 503, public: true },
  // Joining, leaving and reading communities.
  "community.renew_sign_in": { status: 403, public: true },
  /** The member signed in before unset.sh asked to read a tab's pictures (Members tab or editor `scope_missing`). */
  "community.tab_sign_in_again": { status: 403, public: true },
  /** The member's sign-in does not let unset.sh ask for a tab's picture they may see (image route `scope_missing`). */
  "community.pictures_sign_in_again": { status: 403, public: true },
  "community.join_closed": { status: 409, public: true },
  "community.last_admin": { status: 409, public: true },
  "community.members_hidden": { status: 403, public: true },
  "community.not_an_editor": { status: 403, public: true },
  "community.settings_forbidden": { status: 403, public: true },
  "community.answers_needed": { status: 400, public: true },
  "community.questions_changed": { status: 409, public: true },
  "community.join_form_invalid": { status: 400, public: true },
  "community.request_gone": { status: 403, public: true },
  "community.card_invalid": { status: 400, public: true },
  "community.picture_limit": { status: 429, public: true },
  "community.changed": { status: 409, public: true },
  "community.moved": { status: 409, public: true },
  "community.unreachable": { status: 503, public: true },
  // Passkeys and security keys (Settings › Security).
  "security.sign_in_again": { status: 403, public: true },
  "security.expired": { status: 400, public: true },
  "security.refused": { status: 400, public: true },
  "security.invalid": { status: 400, public: true },
  "security.not_found": { status: 404, public: true },
  "security.forbidden": { status: 403, public: true },
  "security.unavailable": { status: 503, public: true },
  /** Adding, renaming, removing a passkey or opening chat needs a confirmation from the last five minutes. */
  "security.passkey_required": { status: 403, public: true },
  /** Changing the ways to confirm, for a member who has a passkey or an authenticator app: a mailed code does not count. */
  "security.strong_confirmation_required": { status: 403, public: true },
  /** Renaming a passkey needs one of the member's passkeys; a code does not count. */
  "security.rename_needs_passkey": { status: 403, public: true },
  "security.passkey_missing": { status: 403, public: true },
  // Other ways to confirm: an authenticator app, codes by email, backup codes (Settings › Security).
  "security.code_refused": { status: 400, public: true },
  "security.code_expired": { status: 400, public: true },
  "security.locked": { status: 429, public: true },
  "security.too_soon": { status: 429, public: true },
  "security.daily_limit": { status: 429, public: true },
  "security.busy": { status: 429, public: true },
  "security.already_set": { status: 409, public: true },
  "security.method_missing": { status: 403, public: true },
  "security.mail_unavailable": { status: 503, public: true },
  "security.mail_failed": { status: 503, public: true },
  // Chat on unset.cc, opened from unset.sh (POST /me/chat/tickets).
  "chat.closed": { status: 403, public: true },
  "chat.unavailable": { status: 503, public: true },
  /** Deleting message history (DELETE /me/chat/history) for a member who never had chat. */
  "chat.no_history": { status: 404, public: true },
  /** Deleting message history takes a passkey, and the member has none (other ways to confirm do not count). */
  "chat.history_needs_passkey": { status: 403, public: true },
  // Signed-in browsers (Settings › Security).
  "devices.sign_in_again": { status: 403, public: true },
  "devices.current": { status: 409, public: true },
  "devices.not_found": { status: 404, public: true },
  "devices.forbidden": { status: 403, public: true },
  "devices.unavailable": { status: 503, public: true },
  // Plugins (Settings › Plugins and a plugin's own page).
  "plugins.not_found": { status: 404, public: true },
  "plugins.not_requested": { status: 400, public: true },
  "plugins.switched_off": { status: 409, public: true },
  "plugins.author_changed": { status: 409, public: true },
  "plugins.values_kept": { status: 409, public: true },
  "plugins.stored_unavailable": { status: 503, public: true },
  "plugins.removal_unfinished": { status: 409, public: true },
  "plugins.forbidden": { status: 403, public: true },
  "plugins.unavailable": { status: 503, public: true },
  "agents.expired": { status: 400, public: true },
  "agents.forbidden": { status: 403, public: true },
  "agents.unavailable": { status: 503, public: true },
  "agents.not_found": { status: 404, public: true },
  "plugins.not_removed": { status: 503, public: true },
  "plugins.sign_in_again": { status: 403, public: true },
  "plugins.setting_invalid": { status: 400, public: true },
  "plugins.changed": { status: 409, public: true },
  "plugins.settings_changed": { status: 409, public: true },
  "plugins.settings_full": { status: 400, public: true },
  "plugins.settings_unavailable": { status: 503, public: true },
  // Deleting the unset.sh account (Settings › Account).
  "account.changed": { status: 409, public: true },
  "account.confirm_mismatch": { status: 400, public: true },
  "account.sign_in_again": { status: 403, public: true },
  "account.forbidden": { status: 403, public: true },
  "account.unavailable": { status: 503, public: true },
  "account.delete_failed": { status: 503, public: true },
  "account.records_failed": { status: 503, public: true },
  "account.records_refused": { status: 403, public: true },
  "account.deletion_waiting": { status: 403, public: true },
  "account.request_sign_in_again": { status: 403, public: true },
  "account.not_needed": { status: 403, public: true },
  "account.no_request": { status: 404, public: true },
  "account.deletion_begun": { status: 409, public: true },
  "account.deletion_changed": { status: 409, public: true },
  "export.sign_in_again": { status: 403, public: true },
  "export.forbidden": { status: 403, public: true },
  "export.passkey_required": { status: 403, public: true },
  "export.unavailable": { status: 503, public: true },
  // The notification inbox.
  "notifications.forbidden": { status: 403, public: true },
  "notifications.unavailable": { status: 503, public: true },
  "notifications.settings_conflict": { status: 409, public: true },
  "notifications.settings_full": { status: 422, public: true },
  "notifications.renew_sign_in": { status: 403, public: true },
  // Web search (SearXNG through the API).
  "search.unavailable": { status: 503, public: true },
  "people.unavailable": { status: 503, public: true },
} as const satisfies Record<string, { status: Status; public: boolean }>;

export type ErrorCode = keyof typeof ERROR_CODES;

/** True when `value` is a catalog code (own key only, so `__proto__` and friends are not codes). */
export const isErrorCode = (value: string): value is ErrorCode => Object.hasOwn(ERROR_CODES, value);
