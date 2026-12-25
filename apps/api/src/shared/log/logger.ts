// This app's log events, on the shared structured logger (@unset-sh/server-kit).
import { defineLogger, type LogFields as Fields, type Logger as AnyLogger } from "@unset-sh/server-kit";
import { StoreError, type StoreErrorCode } from "../store-error.ts";

/** This app's events; the shared logger adds its own and logs anything else as `log.unknown_event`. */
const EVENTS = [
  // The indexer (src/indexer.ts): a Tap message refused by reason, a write that failed by SQLSTATE, and the channel
  // opening and closing. Never a DID or record content.
  "index.event_refused",
  "index.store_failed",
  "index.channel_open",
  "index.channel_silent",
  "index.channel_closed",
  // This process reads Tap's channel from now on, or no longer does (libs/tap/index-reader.ts).
  // At start, where INDEXED_SERVERS names none: every public page is read from its member's PDS.
  "index.no_servers",
  "index.reader_on",
  "index.reader_off",
  "index.reader_failed",
  // The index compared with a member's PDS: how many rows were wrong, or why it could not be compared.
  "index.corrected",
  "index.compare_failed",
  "index.records_missing",
  // A pass over everyone is over: its ms, and as count the rows corrected and the records Tap was told to send meanwhile.
  "index.pass_done",
  // The PDS has another version of records Tap sent, which stay unseen until Tap sends that or the index is compared.
  "index.record_changed",
  "index.repos_added",
  "index.repos_failed",
  "index.repos_removed",
  // Background graph reconciliation: counts and the number of a try only, never account IDs or private record contents.
  "graph.look_failed",
  "graph.sync_done",
  "graph.sync_failed",
  // The page job asking the PDS of accounts reported active again (modules/account/account-checks.ts). Counts only.
  "account.checked",
  "account.check_failed",
  // One try of the page job (modules/page/page-job.ts), by its number as attempt and how it ended as reason: cards, unread,
  // closed, unsettled or pictures, with how long it has been owed its work as ms. `stuck` from the eighth on: the page stays queued, and someone has to look. `look_failed`: the
  // pages that are due could not be read; the next look is seconds away. No DID.
  "page.look_failed",
  "page.sync_done",
  "page.sync_failed",
  "page.sync_waits",
  "page.stuck",
  // Pages nobody could read for a day, closed until they can be.
  "page.closed_unread",
  // Queuing a page whose cards a level change left in the wrong place for the page job failed (wiring/pages.ts). No DID.
  "page.retry_unqueued",
  // The page job's move of a page's cards threw or lost the page lock (modules/page/page-job.ts syncPage). No DID.
  "page.rehome_failed",
  // The HTTP server kit: one line per response, a failed listen, and the shutdown drain.
  "http.request",
  "http.listen_failed",
  "http.drain",
  "tls.cert_expiring",
  // A response that failed its own schema. The route template and the word `response` only.
  "http.response_schema",
  // The startup schema check (libs/postgres/require-schema.ts): the database lacks migrations or could not be read, by
  // reason and count, or holds migrations this release does not have.
  "database.schema_refused",
  "database.schema_ahead",
  // Logins may take advisory locks or store large objects without need: deploy/services/postgres/close-public-rights.sql was not run.
  "database.rights_open",
  // A statement Postgres refused (libs/postgres/refusals.ts), by its SQLSTATE and the constraint it broke, also when the
  // caller expected it or passed over it. Never the key or row.
  "database.refused",
  // `seal:rewrap`: per column, values moved to the active key and values that did not open (both by key id, the
  // `kind`), values a concurrent write replaced, values still on an old key, and a skipped `form` column.
  "seal.rewrap_moved",
  "seal.rewrap_failed",
  "seal.rewrap_raced",
  "seal.rewrap_left",
  "seal.rewrap_skipped",
  "seal.rewrap_done",
  // After a restore: values the keyring does not open, by column and key id, and how many there are in all.
  "seal.check_closed",
  "seal.check_done",
  // The advisory lock: work still running past its hold time, and a session lost while holding a lock (both
  // with the namespace as kind, never the key, which is usually a DID).
  "lock.hold_exceeded",
  "lock.lost",
  // A lease (libs/postgres/work-lease.ts) that ended while its work still ran: the namespace as kind, and as reason
  // `lost`, or `over` when its total time passed. Never the key.
  "lease.lost",
  // Leases unused for an hour, deleted by their job (wiring/housekeeping.ts): count and duration only.
  "lease.sweep_done",
  // The OAuth stores: a stored value whose seal did not open (moved to another row, damaged, or under another key of the
  // same id). The kind says which store: `state`, `session`, `replaced`, `group_grant` or `group_grant_end`. The value is kept;
  // never the key.
  "oauth.unseal_failed",
  // A stored value sealed under a key id the key ring lacks: the row is kept and the read fails as unavailable.
  "oauth.unseal_key_missing",
  // A member's grant that did not open when a sign-in replaced it or their last browser signed out: an error for each,
  // once, with why as reason (key_missing or unreadable). It waits up to a week to open and be ended. No DID.
  "oauth.grant_set_aside",
  // How many of those still wait, at each hourly pass that finds any.
  "oauth.grants_unopened",
  // How many of a member's grants were forgotten here with their server still to end them, as more waited than one
  // account may have (replaced-grants.ts). No DID.
  "oauth.grants_given_up",
  // Community grants of deleted accounts, of members who left and of foundings that could not save theirs
  // (wiring/group-grant-ends.ts): how many their communities' servers took back, and how many were dropped without that,
  // by reason: refused, expired, never_tried or never_kept. Never whose or where.
  "community.grant_revoked",
  "community.grant_unrevoked",
  // A member left a community and unset's own row of their grant on it stayed, for the pass to move later, or the pass
  // could not; the class name as kind. No DID.
  "community.grant_kept",
  // The host did not say within seven days whether a member left a community, and their grant on it was ended all the
  // same: how many, with the reason `no_answer`. Never whose or where.
  "community.leave_unconfirmed",
  // The health answer could not count the grants kept past their time.
  "community.overdue_unread",
  // The same for erased members whose plugins' leftovers are not cleaned in time.
  "plugin.overdue_unread",
  // Expired sign-in state deleted by its job (wiring/housekeeping.ts): count and duration only.
  "oauth.state_sweep_done",
  "oauth.replaced_sweep_done",
  "oauth.replaced_sweep_failed",
  // Background jobs (libs/valkey/jobs.ts), by the job's name: a run that will be tried again or a queue command that
  // failed (the part as phase, the error's class as kind, and what ended the run as reason: stopping, timeout, lost,
  // queue or error), a job out of attempts, the queue out of reach and back, and a stop that did not wait for the last run. `off` is a dev or test API without a queue. Never an identifier.
  "jobs.failed",
  "jobs.exhausted",
  "jobs.queue_away",
  "jobs.queue_back",
  "jobs.stop_cut",
  "jobs.off",
  // Notification retention: the same housekeeping shape, aggregate count and duration only.
  "notification.sweep_done",
  "notification.sweep_failed",
  // Hashes of pictures nobody looked at for a year (libs/postgres/picture-hashes.ts), as above.
  "image.hash_sweep_done",
  "image.hash_sweep_failed",
  // Expired sessions: grants left with no live session are ended and expired rows deleted. Aggregate count only.
  "session.sweep_done",
  "session.sweep_failed",
  // A follow or friend notification that could not be stored. The action itself already succeeded. Reason only.
  "graph.tell_failed",
  // Whether an account is active could not be read, so nobody was let in and a notice waits. Reason only.
  "graph.account_check_failed",
  "communities.tell_failed",
  // A report was sent, but holding the reported new member's limits failed. No identifier.
  "trust.hold_failed",
  // A sign-in alert that could not be stored. The sign-in itself already succeeded. No identifier.
  "notification.sign_in_failed",
  // The confirmed-email cache (shared/identity/email.ts): its write failed, or the check at sign-in threw. The answer
  // is asked for again later; no identifier, and never the address.
  "email.save_failed",
  "email.check_failed",
  // The OAuth client: the library dropped a token set (on every callback, on sign-out, or a failed refresh),
  // with one reason word: revoked, refresh_failed, invalid or other. It ends no app session.
  "oauth.session_deleted",
  // Starting a sign-in: a failure that is none of the expected ones (the error class as kind, never its message).
  "oauth.authorize_failed",
  // Completing it: a callback failure that is none of the expected ones (the error class, or a fixed word, as
  // kind). No DID.
  "oauth.callback_failed",
  // A PDS call: a 401 while the token set is still stored (not a logout), and a failure whose class
  // was not one of the expected ones. `kind` is the class name, never the message (it can carry a DID).
  "pds.401_with_live_set",
  "pds.account_unread",
  "pds.unexpected",
  // A call the member's grant does not cover (a session from before the app asked for a permission). No field.
  "pds.scope_missing",
  "pds.space_open",
  "pds.space_untold",
  // A member's report that did not reach the moderation service: the failure's kind, and the transient code or the
  // XRPC error name and status as reason and status. No reporter, subject or text.
  "report.failed",
  // A report that failed and whose claim could not be released (libs/valkey/report-once.ts): the same report, sent again
  // within its window, is answered as sent and not forwarded. The error's class name as kind. No reporter or subject.
  "report.claim_kept",
  // A community the member asked for that was not founded, or founded without unset's grant on it
  // (libs/atproto/group-host/provision.ts): the phase, the error's class name as kind, or the host's status. No DID.
  "community.found_failed",
  // A member's founder status on the group host that unset could not end after founding (provision.ts endFounder):
  // the host's status or the error's class name as kind; `FounderListCut`, also from the job, when the host lists more
  // founders than are read in one go. No DID.
  "community.founder_kept",
  // Founders a founding left on the group host, ended by the job (wiring/founder-ends.ts): how many. No DID.
  "community.founder_ended",
  "page.audience_unpublished",
  // Pictures no public card shows that stay in a member's repo for now (modules/page/loose-pictures.ts): how many as
  // count, and as reason whether the page job tries again (later) or the member's next sign-in does (permission). No DID.
  "page.pictures_public",
  // A revocation that failed when a grant ended (libs/atproto/oauth/grant.ts: the last browser's sign-out, a
  // refused callback's stray grant, or a lock or count that failed). `kind` is the class name. No DID.
  "oauth.revoke_failed",
  // Members' page levels in Postgres at each daily page sweep (modules/page/jobs.ts), by kind: verified, unverified or missing.
  "authz.levels",
  "authz.levels_uncounted",
  // One call a running plugin made to Core (libs/plugin-sandbox): how it was answered as reason, and ms. No operation
  // or DID.
  "plugin.call",
  // A plugin package's manifest that Core refused (modules/plugins parseManifest): which field, as reason. No name.
  "plugin.package_refused",
  "plugin.bookmark_uncounted",
  "plugin.approved_list_unreadable",
  // A member's event for one of their plugins (modules/plugins/plugin-events.ts): the plugin's run failed (its error as
  // reason), and a job whose id names no event this build knows. No member or plugin.
  "plugin.event_failed",
  "plugin.event_unreadable",
  // The stored values of erased members deleted again (wiring/plugin-leftovers.ts); `count` is how many members.
  "plugin.leftovers_done",
  "plugin.consents_settled",
  "plugin.consents_not_settled",
  // The API could not queue an event about a member for their plugins (modules/plugins/events.ts raiseFor). No member.
  "plugin.event_raise_failed",
  // Deleting an account stopped part-way (modules/account/erasure.ts): the step that did not finish as reason (chat,
  // rows, grant or facts) only. No DID, user id or localpart.
  "account.erase_incomplete",
  // Deleting an account where chat is not configured found a chat row that was not pending (modules/account/
  // erasure.ts): the row goes with the others, since no homeserver is reachable to hold anything. No field.
  "account.erase_chat_unconfigured",
  // The retry, every five minutes, of erasures that stopped part-way (libs/auth/user-erasure.ts): how many it finished, and a
  // run or one erasure that failed (the step as reason, or the run's phase and reason). No DID or user id.
  "account.erasure_retried",
  // A member's records were deleted from their PDS but for those no sign-in of ours may delete (libs/auth/accounts.ts):
  // in how many places as count. No DID, collection or key.
  "account.records_left",
  // Deleting a member's records from their PDS did not finish, so nothing on unset.sh was deleted either: why as reason
  // (time_up, unclear_end, or how the call ended), and how many of their own spaces were done as count. No DID or address.
  "account.records_failed",
  "account.erasure_retry_failed",
  // The hourly look for users without an atproto account (libs/auth/user-erasure.ts): how many it deleted, and a run
  // that failed. More than none means that something wrote a user and their account apart. No DID or user id.
  "account.accountless_deleted",
  "account.accountless_sweep_failed",
  // The hourly removal of sign-ups that never agreed to the terms (libs/auth/user-erasure.ts): how many went, and a
  // run or one removal that failed (the step as reason). No DID or user id.
  "account.signup_abandoned",
  "account.signup_sweep_failed",
  // A deletion's email warning was not sent (libs/auth/deletion-requests.ts): `requested` or `deleted` as kind, and
  // whether the mail server refused it or never answered as reason. No address.
  "account.deletion_mail_failed",
  // A way to confirm was added, removed or replaced, and the member could not be told of it in the inbox, or by email
  // (libs/auth/factor-notices.ts): what changed as kind, and for the email whether the mail server refused it or never
  // answered as reason. No address.
  "account.security_notice_failed",
  "account.security_mail_failed",
  "agents.token_sweep_done",
  "agents.token_sweep_failed",
  // A chat key reset's or history deletion's email notice was not sent (wiring/chat.ts `tell`); the inbox has it. The
  // notice as reason only.
  "chat.notice_mail_failed",
  // Deleting an account could not delete the encrypted chat key copy in the member's own space (domains/chat/
  // lifecycle.ts); the erase goes on. No field.
  "chat.space_copy_delete_failed",
  // Chat is configured without the media bucket's delete-only key (wiring/chat-accounts.ts): deleting a message with a file, a history
  // deletion and erasing a member with chat answer unavailable until it is. No field.
  "chat.media_unconfigured",
  // Better Auth (src/libs/auth/): a message from the library at warn or above (its level as kind, never the
  // message, which can carry request data).
  "auth.library",
  // Whether an account is being deleted could not be read at its sign-in, which is refused until it can: by class only.
  "auth.deletion_unread",
  // The first use of a session came from web without a word about its browser: the member is not signed in until a
  // request says it. A route of web's forgot to. Nothing about the session or the browser.
  "auth.browser_unnamed",
  // The MCP server (src/libs/auth/agents.ts) failed a request out of band: its error class as kind.
  "agents.mcp_failed",
  // The automatic text checks (shared/text-safety): a flag raised (kind address, term or classifier), a classifier
  // that did not answer, and a flag not filed with the moderators (the answer as reason). No DID, words or address.
  "text_check.flagged",
  "text_check.unavailable",
  "text_check.unfiled",
  // The known-abuse list file: loaded (entry count), or a reload that failed and kept the last lists (error class).
  "text_check.lists_loaded",
  "text_check.lists_kept",
  // A new picture matched the known-abuse list (modules/image/safety.ts): whether its evidence was kept (phase) and
  // its flag filed (kind), never the member, the picture or the match.
  "picture.screen_matched",
  // The job that screens pictures on cards (modules/image/page-pictures.ts) left one for a later view: its account's
  // share of the hour, or everyone's, was used up (kind).
  "picture.screen_limited",
  // Evidence retention (libs/postgres/evidence-store.ts): packages destroyed, aggregate count only.
  // A match whose report Ozone had not taken (wiring/evidence-reports.ts): taken now, or why it was not (the answer as
  // reason; `overdue`: for over an hour). A taken report whose package could not be marked is sent once more. Counts only.
  "evidence.reported_again",
  "evidence.unreported",
  "evidence.report_unmarked",
  "evidence.unreported_unread",
  "evidence.sweep_done",
  "evidence.sweep_failed",
  // Best-effort work that failed (shared/log/warn.ts), by the error's class name only: a sign-in's side effects, a
  // graph pointer or requeue, a cache copy or watch, an allowance refund, a chat block sync, a lookup a step can do
  // without.
  "sign_in.inbox_failed",
  "sign_in.account_check_failed",
  "sign_in.page_sync_failed",
  "graph.untell_failed",
  "graph.pending_failed",
  "graph.requeue_failed",
  // A follower or friend list past half of what one read takes (libs/atproto/listing.ts), its size in whole thousands.
  "graph.list_long",
  "notification.settings_watch_failed",
  "notification.names_unread",
  "image.verdict_cache_failed",
  "image.line_standing_unread",
  "image.screen_later_failed",
  "image.hashes_failed",
  "evidence.handle_failed",
  "trust.refund_failed",
  "chat.block_sync_failed",
  "community.domain_failed",
  "community.notice_failed",
  "export.chat_server_failed",
  // Evidence packages kept over 7 days ago that no moderator has notified or dismissed: the count only.
  "evidence.review_stale",
] as const;

/** The code a logged error carries: a store failure's own, or `internal.error` for anything else. */
type ErrorCode = StoreErrorCode | "internal.error";

export const createLogger = defineLogger(EVENTS, (error): ErrorCode =>
  error instanceof StoreError ? error.code : "internal.error",
);
export type Logger = ReturnType<typeof createLogger>;
export type LogEvent = Logger extends AnyLogger<infer E, ErrorCode> ? E : never;
export type LogFields = Fields<ErrorCode>;
