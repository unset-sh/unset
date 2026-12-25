// English text for each public error code, until the i18n slice turns this into the EN/FR catalogs.
import { ERROR_CODES, type ErrorCode, isErrorCode } from "./catalog.ts";

type PublicCode = {
  [C in keyof typeof ERROR_CODES]: (typeof ERROR_CODES)[C]["public"] extends true ? C : never;
}[keyof typeof ERROR_CODES];

/** What a page says for each public code. Plain text; the page escapes it like any other string. */
export const ERROR_MESSAGES: Record<PublicCode, string> = {
  "http.bad_request": "That request could not be understood.",
  "http.not_found": "That page does not exist.",
  "http.method_not_allowed": "That action is not allowed here.",
  "http.unsupported_media_type": "That kind of content is not accepted here.",
  "http.payload_too_large": "That is too large to send.",
  "http.misdirected": "That request reached the wrong address.",
  "http.rate_limited": "Too many tries. Wait a moment and try again.",
  "http.deadline": "That took too long. Try again.",
  "http.outcome_unknown": "That took too long, so we can't tell yet whether it went through. Reload the page to see.",
  "http.page_outdated":
    "This page was opened before unset was updated, so nothing was saved. Copy what you want to keep, then reload the page.",
  "csrf.denied": "The form expired or came from another site. Reload the page and try again.",
  "login.attempt_missing": "Open the sign-in page again, with cookies allowed, and try once more.",
  "internal.error": "Something went wrong on our side.",
  "service.unavailable": "This is unavailable right now. Try again soon.",
  "login.handle_invalid": "That is not a handle. A handle looks like a domain name.",
  "login.handle_not_found": "No account uses that handle.",
  "login.handle_unverified": "That handle is not confirmed by its account.",
  "login.identity_unavailable": "That handle could not be looked up right now. Try again soon.",
  "login.pds_unreachable": "Your account provider could not be reached. Try again soon.",
  "login.failed": "Sign-in could not start. Try again.",
  "login.sign_up_closed": "Creating an account here isn't open yet. You can sign in with an account you already have.",
  "login.expired": "That sign-in step expired. Start again.",
  "login.state_mismatch": "That sign-in was started in another browser or tab. Start again here.",
  "login.consent_denied": "Sign-in was cancelled at the account's server.",
  "login.scope_insufficient": "Your account provider did not grant what unset needs. Try again and allow access.",
  "login.spaces_unsupported":
    "Your account provider doesn't support private spaces yet, and unset needs them. You can still look around without signing in.",
  "login.account_mismatch": "You signed in as a different account than the one you typed. Try again.",
  "login.other_account":
    "This browser was signed in to another account. Sign out there first, then sign in here again.",
  "login.already_signed_in":
    "This browser was signed in from another tab in the meantime. Go on there, or try again here if you are signed out.",
  "login.replaced":
    "You started another sign-in in this browser after that one, so that one was stopped. Finish the newer one, or start again here.",
  "login.deleting":
    "This unset account is still being deleted. You can sign in to start a new one once that has finished.",
  "login.session_ended": "That sign-in ended. Sign in again.",
  "login.unfinished": "That sign-in didn't finish in this browser, so nobody is signed in here. Sign in again.",
  "login.reconnect": "unset is no longer connected to your account's server. Reconnect, then try again.",
  "logout.failed": "Could not sign you out, try again.",
  "email.unavailable": "Your account provider did not answer just now. Try again in a minute.",
  "prefs.invalid": "Choose one of the options and save again.",
  "prefs.conflict": "This choice changed somewhere else since you opened this. Reload, then choose again.",
  "profile.invalid": "Something on your page could not be read. Check it and try again.",
  "profile.too_long": "Part of your page is too long.",
  "profile.text_refused": "This text can't be saved as it is. Remove what you last added to it, then save again.",
  "profile.name_reserved": "That name is kept for unset's own accounts. Choose another.",
  "profile.page_gone":
    "Your page isn't there, so this can't be finished: open Settings › Privacy in another tab, choose who can see your page, then try again here.",
  "profile.conflict": "Your page changed somewhere else since you opened it. Reload to see it, then save again.",
  "profile.forbidden": "Your account is not allowed to see or change this page.",
  "profile.pds_unavailable": "Your account provider is not answering. The save may be incomplete. Try again.",
  "profile.sign_in_again":
    "Your changes were not saved: unset needs a fresh sign-in for your page. Sign in again, then save.",
  "picture.off": "Pictures can't be added here yet.",
  "picture.forbidden": "Your account is not allowed to add pictures.",
  "picture.too_large":
    "That picture is too large. Use one under 30 MB, at most 12,000 pixels on a side and 70 million in all.",
  "picture.unsupported": "That file is not a picture unset can use. Use a JPEG, PNG, WebP or AVIF.",
  "picture.animated": "Moving pictures can't be added. Use a still JPEG, PNG, WebP or AVIF.",
  "picture.unreadable": "That picture could not be read. It may be damaged. Try saving it again, or use another.",
  "picture.too_detailed": "That picture has too much detail to store. Try a smaller or simpler one.",
  "picture.refused": "That picture can't be added to unset.",
  "picture.too_many": "You have sent 50 pictures today, the most for one day. Try again tomorrow.",
  "picture.new_member_limit":
    "New members can add 20 pictures a day. Try again tomorrow, or see how to lift this in Settings › Account.",
  "picture.busy": "Another picture is still being added. Wait for it to finish, then try again.",
  "picture.crowded": "Pictures are busy right now. Try again in a minute.",
  "picture.too_slow": "The picture was coming in too slowly while others were waiting. Please try again.",
  "picture.unavailable": "The picture could not be added right now. Try again.",
  "pictures.unavailable": "Your pictures could not be reached right now. Try again in a minute.",
  "pictures.not_found": "That picture is already gone.",
  "pictures.changed": "Your cards changed while the picture was being deleted. Nothing was lost; try again.",
  "page.busy": "Another change to this page is still being saved, so yours was not. Try again in a few seconds.",
  "privacy.conflict": "Your page changed somewhere else since you opened this. Reload, then choose again.",
  "privacy.sign_in_again": "To save these choices, unset needs a fresh sign-in. Sign in again, then save.",
  "privacy.unavailable": "Your choice could not be read or saved right now. Reload to see what is set, then try again.",
  "style.conflict": "Your page's look changed somewhere else since you opened this, so nothing was saved.",
  "style.no_page":
    "Your page's look is saved with your page, and there is no page right now. If you never had one, add a first card in another tab. If you had one, or chose who can see it before, choose again who can see it in Settings › Privacy. Then save here again. Your choice is still here.",
  "style.unavailable": "Your page's look could not be read or saved right now. Try again.",
  "style.sign_in_again": "To save your page's look, unset needs a fresh sign-in. Sign in again, then save.",
  // Nothing was saved (server PUT /me/discoverability records the page's level before it saves).
  "discoverability.unavailable": "Your Search and AI choices could not be read or saved right now. Try again.",
  "graph.sign_in_again":
    "Nothing was changed: unset needs a fresh sign-in for this. Sign in again, then try once more.",
  "graph.inbox_missing": "This member can't take requests yet. They will once they next open unset.",
  "graph.blocked": "You can't follow this member or ask to be friends.",
  "graph.requests_closed": "This member isn't taking friend requests from you.",
  "graph.new_member_limit":
    "New members can follow 20 people and ask 10 to be friends each day. Try again tomorrow, or see how to lift this in Settings › Account.",
  "graph.chosen_full": "You've chosen as many people as you can. Take someone off to add another.",
  "graph.already_friends": "You are friends already.",
  "graph.friendship_changed":
    "Something about this friendship changed in the meantime, so nothing was done. Look at what you can do now.",
  "graph.unavailable": "That could not be done right now. Try again.",
  "bookmarks.full": "You've saved as many bookmarks as you can. Remove one to save another.",
  "bookmarks.changed": "Another app changed that bookmark just now, so it was kept. Look at it again.",
  "bookmarks.unavailable": "Your bookmarks could not be reached right now. Try again.",
  "link.unreadable": "unset couldn't read that page. Fill in the title yourself.",
  "link.unavailable": "That page couldn't be reached right now. Fill in the title yourself, or try again.",
  "link.busy": "Too many pages are being read right now. Fill in the title yourself, or try again in a moment.",
  "report.sign_in_again": "To report, unset needs a fresh sign-in. Sign in again, then report.",
  "report.unavailable": "Your report could not be sent right now. Try again.",
  "report.refused": "unset's moderation service did not accept this report, so it was not sent.",
  "community.handle_taken": "That address is taken. Choose another.",
  "community.name_reserved": "That name is kept for unset's own accounts. Choose another.",
  "community.not_allowed": "Communities can't be started from your account yet.",
  "community.new_member_limit":
    "New members can start a community once their first week is up, or sooner. See how in Settings › Account.",
  "community.sign_in_again": "To start a community, unset needs a fresh sign-in. Sign in again, then start one.",
  "community.unavailable": "Your community could not be started right now. Try again.",
  "community.renew_sign_in": "To join communities, unset needs a fresh sign-in. Sign in again to continue.",
  "community.tab_sign_in_again":
    "To show this page's pictures, unset needs a fresh sign-in. Sign in again to see them.",
  "community.pictures_sign_in_again":
    "To show this page's pictures, unset needs a fresh sign-in. Sign in again to see them.",
  "community.join_closed": "This community takes new members by invitation only.",
  "community.last_admin": "You're this community's only admin, so you can't leave it yet.",
  "community.members_hidden": "Only this community's members can see who is in it.",
  "community.not_an_editor": "Only this community's admins can change its pages.",
  "community.settings_forbidden": "Only this community's admins can change its settings.",
  "community.answers_needed": "Answer each question, in up to 250 characters, then send your request.",
  "community.questions_changed":
    "This community changed its questions, so your request was not sent. Answer them as they are now, then send it.",
  "community.join_form_invalid":
    "Keep to 10 rules and 5 questions: a rule's title up to 64 characters and its text up to 500, a question up to 120.",
  "community.request_gone": "That request is no longer waiting, or only this community's admins can answer it.",
  "community.card_invalid": "That card can't be saved. Check its text and try again.",
  "community.picture_limit":
    "This picture couldn't be stored: the community has added as many pictures as it can today, or the file is too large. Try again tomorrow.",
  "community.changed": "This page changed since you opened it. Reload it, then try again.",
  "community.moved":
    "This address belongs to another community now, so nothing was saved. Copy what you want to keep, then open your community again.",
  "community.unreachable": "Communities can't be reached right now. Try again.",
  "community.incomplete":
    "Your community was started, but unset couldn't finish setting it up. Don't start it again: its address is taken by it now.",
  "security.sign_in_again":
    "To add a passkey, you need to have signed in recently: within 10 minutes for your first one, within a day for another. Sign out, sign in again, then add it.",
  "security.expired": "That took too long, or the page was used twice. Try again.",
  "security.refused":
    "Your passkey could not be checked. It must confirm it's you with a face, fingerprint or PIN. Try again or use another.",
  "security.invalid": "Give the passkey a name, up to 64 characters.",
  "security.not_found": "That passkey is not on your account any more. Reload to see your passkeys.",
  "security.forbidden": "Your account is not allowed to change its passkeys.",
  "security.unavailable": "Your passkeys could not be read or changed right now. Try again.",
  "security.passkey_required": "Confirm it's you first.",
  "security.strong_confirmation_required":
    "Confirm it's you first, with a passkey, your authenticator app or a backup code. A code by email isn't enough for this. You can do it in Settings, under Security.",
  "security.rename_needs_passkey":
    "Please use your passkey to rename it. Renaming a passkey needs one of your passkeys, and JavaScript turned on.",
  "security.passkey_missing":
    "You need a way to confirm it's you for this. Add one in Settings, under Security, then try again.",
  "security.code_refused": "That code didn't work. Check it and try again.",
  "security.code_expired": "That code has run out. Send another code, or use the newest one.",
  "security.locked": "Too many codes didn't work. Try again in 15 minutes, or tomorrow if it says this again.",
  "security.busy": "That's a lot of security changes in a short time. Wait a minute, then try again.",
  "security.too_soon": "A code was just sent. Check your email, or ask for a new one in a minute.",
  "security.daily_limit": "No more codes are sent until tomorrow. Use the newest one, or another way to confirm.",
  "security.already_set": "You already have an authenticator app. Remove it first to connect another.",
  "security.method_missing": "That way to confirm isn't set up on your account.",
  "security.mail_unavailable": "unset can't send email right now. Use another way to confirm.",
  "security.mail_failed": "The code couldn't be sent. Check the address, or try again in a minute.",
  "chat.closed": "Messages is closed for your account.",
  "chat.unavailable": "Messages isn't answering right now. Try again in a moment.",
  "chat.no_history": "You have no message history to delete.",
  "chat.history_needs_passkey":
    "Deleting your message history needs a passkey. Add one in Settings, under Security, then try again.",
  "devices.sign_in_again":
    "To see your devices, you need to have signed in within the last day. Sign out, sign in again, then come back.",
  "devices.current": "To sign out this browser, use Sign out.",
  "devices.not_found": "That browser is already signed out. Reload to see your devices.",
  "devices.forbidden": "Your account is not allowed to see its devices.",
  "devices.unavailable": "Your devices could not be read or signed out right now. Try again.",
  "plugins.not_found": "That plugin is not installed, or is no longer offered.",
  "plugins.not_requested": "That plugin did not ask for that permission.",
  "plugins.switched_off":
    "That plugin is switched off for everyone right now, so it can't be added or given more permissions.",
  "plugins.author_changed": "That plugin now comes from another author. Check what it may do, then add it again.",
  "plugins.values_kept":
    "This plugin stored something for you before. Choose whether it gets that back or starts with nothing.",
  "plugins.stored_unavailable": "What your plugins stored can't be read or deleted right now. Try again.",
  "plugins.removal_unfinished":
    "Removing this plugin has not finished, so your permissions were not saved and it stays off. Remove it again, or choose to add it again.",
  "plugins.forbidden": "You can't change plugins from this session.",
  "plugins.unavailable": "Plugins can't be reached right now. Try again.",
  "agents.expired": "This request has expired or was already answered. Start connecting again from the app.",
  "agents.forbidden": "You can't connect apps from this session.",
  "agents.unavailable": "Connecting apps isn't available right now. Try again.",
  "agents.not_found": "That app is already disconnected. Reload to see your connected apps.",
  "plugins.not_removed":
    "The plugin's permissions are off, but its removal couldn't be finished yet, so it is still listed. Remove it again to finish.",
  "plugins.sign_in_again":
    "To add a plugin or give it more permissions, sign out and sign in again, then come back within ten minutes.",
  "plugins.setting_invalid": "One of the options is not a value this plugin takes. Check them and save again.",
  "plugins.changed":
    "This plugin was changed or updated since you opened this page. Reload the page to go on using it.",
  "plugins.settings_changed":
    "This plugin was added again or changed since you opened this page, so your options were not saved. Reload the page and check them.",
  "plugins.settings_full": "This plugin has stored as much as it may for you, so your options could not be saved.",
  "plugins.settings_unavailable": "This plugin's options can't be read or saved right now. Try again.",
  "account.changed":
    "This browser is signed in to another account now, so nothing was changed. Sign in to this page's account again in another tab and send it once more, or copy what you want to keep and reload.",
  "account.confirm_mismatch": "That does not match. Type it exactly as shown to delete your account.",
  "account.sign_in_again": "To delete your account, sign out and sign in again, then come back within ten minutes.",
  "account.forbidden": "Your account is not allowed to delete itself.",
  "account.unavailable": "Your account could not be deleted right now. Nothing was deleted. Try again.",
  "account.deletion_waiting":
    "Your deletion request is still waiting. You can delete your account once its 72 hours are up.",
  "account.request_sign_in_again":
    "To ask for deletion, sign out and sign in again, then come back within ten minutes.",
  "account.not_needed": "You can delete your account now, below. No request is needed.",
  "account.no_request": "That deletion request is no longer pending.",
  "account.deletion_begun": "Deleting your unset account has already begun, so the request can no longer be cancelled.",
  "account.deletion_changed":
    "Deleting your unset account has gone on since you opened this page, and this page now shows how far. Nothing was deleted just now. Read it again, then confirm if you still want to.",
  "account.records_failed":
    "Not everything unset saved in your account could be deleted. Your unset account is still here, and only you can finish this. Try again.",
  "account.records_refused":
    "Your account provider does not let unset delete everything it saved there. Your unset account is still here. Sign out and in again, which may give unset the permission it lacks. Or delete your unset account and leave what unset saved: it then stays in your account.",
  "account.delete_failed": "Your account could not be deleted just now. Try again.",
  "export.sign_in_again": "To download your data, sign out and sign in again, then download it straight away.",
  "export.forbidden": "Your account is not allowed to download its data.",
  "export.passkey_required": "Confirm it's you, then download your data again.",
  "export.unavailable": "Your data could not be gathered right now. Nothing is missing from your account. Try again.",
  "notifications.forbidden": "Your account is not allowed to see its notifications.",
  "notifications.unavailable": "Your notifications could not be read or changed right now. Try again.",
  "notifications.settings_conflict":
    "Your notification settings changed somewhere else since you opened this. Reload, then choose again.",
  "notifications.settings_full":
    "Your list of notification settings is full, so nothing was saved. Choose Back to the default for a sender to make room, then save again.",
  "notifications.renew_sign_in":
    "To save notification settings, unset needs a fresh sign-in. Sign in again, then save.",
  "search.unavailable": "Web search is not answering right now. Try again in a moment.",
  "people.unavailable": "People search is not answering right now. Try again in a moment.",
};

/** What a page says for a code that arrives as a plain string (an error's message); an unknown one reads as the generic failure. */
export const messageForString = (code: string): string =>
  isErrorCode(code) ? messageOf(code) : ERROR_MESSAGES["internal.error"];

/** What a page says for `code`; a code no page may show reads as the generic failure. */
export const messageOf = (code: ErrorCode): string =>
  ERROR_CODES[code].public ? ERROR_MESSAGES[code as PublicCode] : ERROR_MESSAGES["internal.error"];
