// The `app` schema's tables, as migrations 0005 and later create them, and the chat door's `door` schema. Drizzle Kit reads this file through
// drizzle.config.ts and writes each change's migration into migrations/, which src/migrate-cli.ts applies.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  bytea,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const app = pgSchema("app");

// The domains migrations 0003, 0004 and `sign_in_jwe` create in schema `types`. Their checks live in the database; the column type
// is the domain's name, so a column that holds a DID or a seal envelope is found by type in pg_catalog.
const did = customType<{ data: string }>({ dataType: () => "types.did" });
const sealed = customType<{ data: string }>({ dataType: () => "types.sealed" });
const transactionId = customType<{ data: string }>({ dataType: () => "xid8" });
const jwe = customType<{ data: string }>({ dataType: () => "types.jwe" });

// The OAuth tables hold their value in `jwe`. Where there is a `sealed` too, it is from the releases before it: a row without the mark that
// libs/postgres/jwe-row.ts puts there was last written by one of those, and its `jwe`, if any, is out of date.

export const oauthState = app.table("oauth_state", {
  key: text().primaryKey(),
  sealed: sealed().notNull(),
  jwe: jwe(),
  expiresAt: timestamp("expires_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
});

export const oauthSession = app.table("oauth_session", {
  did: did().primaryKey(),
  sealed: sealed().notNull(),
  jwe: jwe(),
  clientKid: text("client_kid").notNull(),
  updatedAt: timestamp("updated_at", {
    withTimezone: true,
    mode: "date",
  }).notNull(),
  /** When the hourly cleanup last tried to end the grant or asked about it: the ones longest without a try go first. */
  triedAt: timestamp("tried_at", { withTimezone: true, mode: "date" }),
});

/**
 * A grant out of use, until it is ended at the member's server (apps/api replaced-grants.ts): a new sign-in took its place
 * or its last browser signed out. It is written in the statement that takes it out of use, so a process that stops leaves
 * a record of what is still to end. It holds one of the two: `jwe`, or `stored_jwe` when it did not open then, as it was
 * in `oauth_session` and sealed to that row.
 */
export const replacedGrant = app.table(
  "replaced_grant",
  {
    id: uuid().primaryKey(),
    did: did().notNull(),
    jwe: jwe(),
    replacedAt: timestamp("replaced_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    storedJwe: jwe("stored_jwe"),
    /** When the hourly cleanup last asked the server to end it: the ones longest without a try go first. */
    triedAt: timestamp("tried_at", { withTimezone: true, mode: "date" }),
    /** The issuer that gave it, so a server with many here gets no more tries than another. Null where it did not open. */
    server: text(),
  },
  (table) => [check("replaced_grant_one_value", sql`num_nonnulls(${table.jwe}, ${table.storedJwe}) = 1`)],
);

/**
 * unset's OAuth grant on a community (an Atmosphere Group) through one member, the token set
 * @atproto/oauth-client keeps for it: the group host checks that member's roles at every use, so each member who
 * approved unset holds their own. `key` is `<group DID> <member DID>`, the row the seal is bound to. Both
 * times are set while the member is leaving: since when, and when to ask the host next whether they have left.
 */
export const groupGrant = app.table(
  "group_grant",
  {
    key: text().primaryKey(),
    groupDid: did("group_did").notNull(),
    memberDid: did("member_did").notNull(),
    sealed: sealed().notNull(),
    jwe: jwe(),
    clientKid: text("client_kid").notNull(),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    leavingSince: timestamp("leaving_since", { withTimezone: true, mode: "date" }),
    leaveCheckAt: timestamp("leave_check_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    check("group_grant_key", sql`${table.key} = ${table.groupDid} || ' ' || ${table.memberDid}`),
    index("group_grant_member").on(table.memberDid),
  ],
);

/**
 * What is left to revoke of the `group_grant`s of members who deleted their account or left the community, and of one
 * that could not be saved (apps/api libs/postgres/group-grant-ends.ts): the token, its key and the host, sealed to `id`,
 * and nothing outside the seal that names a member or a community. One that did not open as it moved is kept as it was,
 * and `sealed_as` is then the `group_grant.key` it is sealed to, which names both. A row goes once its host has
 * answered, and by `expires_at` in any case.
 */
export const groupGrantEnd = app.table(
  "group_grant_end",
  {
    id: uuid().primaryKey(),
    sealed: sealed(),
    jwe: jwe(),
    sealedAs: text("sealed_as"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    nextAt: timestamp("next_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    attempts: integer().notNull().default(0),
  },
  (table) => [index("group_grant_end_next_at").on(table.nextAt)],
);

/**
 * One inbox row, keyed by Better Auth's user id, which never leaves the API. No foreign key to `auth.user`: the
 * `backend` role cannot see the `auth` schema. No text a person typed is stored; a plugin's notice keeps the
 * plugin's own text.
 */
export const notification = app.table(
  "notification",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`pg_catalog.gen_random_uuid()`),
    userId: uuid("user_id").notNull(),
    reason: text("reason").notNull(),
    topic: text("topic"),
    /** The member a follow or friend entry is about, whatever handle `topic` shows; null for the others. */
    about: did("about"),
    text: text("text"),
    /** A plugin's notice only: the plugin's name, whose page it opens, and the place in that page. */
    plugin: text("plugin"),
    pluginPlace: text("plugin_place"),
    dedupeKey: text("dedupe_key"),
    olderSessionsOnly: boolean("older_sessions_only").notNull().default(false),
    /** When what it tells of happened, which is what a member reads. */
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    /** When it was stored: what the list goes by and how far a member has seen it, as it can tell of something earlier. */
    arrivedAt: timestamp("arrived_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`clock_timestamp()`),
    /** When a sign-in alert was marked seen for every session. Kept for rows that have it: nothing writes or reads it to list. */
    seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }),
    /** The session whose action sent it, which does not see it for its first day and never dismisses it. */
    requesterSessionId: uuid("requester_session_id"),
    /** The sessions that dismissed a notice about the account's security: it is gone for them and stays for the others. */
    dismissedBy: uuid("dismissed_by")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** False for a sender the member keeps off the badge: listed, never counted. */
    counted: boolean("counted").notNull().default(true),
  },
  (table) => [
    uniqueIndex("notification_user_dedupe").on(table.userId, table.dedupeKey),
    index("notification_user_created").on(table.userId, table.createdAt.desc()),
    check(
      "notification_reason",
      sql`${table.reason} IN ('sign_in', 'follow_request', 'friend_request', 'follow_accepted', 'friend_accepted', 'follow_ended', 'friend_ended', 'follower_removed', 'chat_key_reset', 'chat_history_deleted', 'new_follower', 'plugin', 'community_join_request', 'community_accepted', 'account_deletion_requested', 'security_changed', 'space_open', 'space_closed', 'space_limited')`,
    ),
    check(
      "notification_text",
      sql`(${table.reason} = 'plugin') = (${table.text} IS NOT NULL) AND (${table.text} IS NULL OR length(${table.text}) BETWEEN 1 AND 1400)`,
    ),
    check(
      "notification_plugin",
      sql`(${table.plugin} IS NULL OR ${table.reason} = 'plugin') AND (${table.pluginPlace} IS NULL OR ${table.plugin} IS NOT NULL) AND (${table.plugin} IS NULL OR length(${table.plugin}) BETWEEN 2 AND 40) AND (${table.pluginPlace} IS NULL OR length(${table.pluginPlace}) BETWEEN 1 AND 200)`,
    ),
    check("notification_topic", sql`${table.topic} IS NULL OR length(${table.topic}) BETWEEN 1 AND 64`),
    check("notification_dedupe_key", sql`${table.dedupeKey} IS NULL OR length(${table.dedupeKey}) BETWEEN 1 AND 128`),
  ],
);

/**
 * An event a member was told of, or would have been had they not hidden its sender or had it not been taken back. The
 * same event delivered again is no second notice, also once its entry is dismissed. Kept as long as an entry is.
 */
export const notificationEvent = app.table(
  "notification_event",
  {
    userId: uuid("user_id").notNull(),
    /** A digest of the reason and the sender's own key for the event. */
    event: text("event").notNull(),
    reason: text("reason").notNull(),
    /** The member or community it is about, as its entry has it. */
    about: did("about"),
    /** The entry that stands for it, which may be dismissed since; null when none was stored. */
    notificationId: uuid("notification_id"),
    withdrawn: boolean("withdrawn").notNull().default(false),
    handledAt: timestamp("handled_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.event] }),
    check("notification_event_digest", sql`length(${table.event}) = 43`),
  ],
);

/**
 * Which senders a member hides or keeps off the bell, as last read from the record in their private space, so a notice is
 * listed by it without asking their server. `choices` is null until it was read once: what the member hides is then not
 * known. Keyed as the inbox is, by Better Auth's user id.
 */
export const notificationChoices = app.table(
  "notification_choices",
  {
    userId: uuid("user_id").primaryKey(),
    /** `{ "<sender>": { "show": …, "badge": … } }`, a sender with no choice of its own left out. */
    choices: jsonb("choices"),
    /** Senders hidden here whose record does not say so yet, once for each request that hid it, in the order they came. */
    muted: text("muted")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** The request that hid each of `muted`, in the same order. */
    mutedBy: uuid("muted_by")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** How often a sender was hidden here, so a save knows of one that came after it. */
    hides: bigint("hides", { mode: "number" }).notNull().default(0),
    /** Counts what made an earlier read old, so one that began before it is not kept. */
    version: bigint("version", { mode: "number" }).notNull().default(0),
    /** When the record was read, or null once it is known to have changed since. */
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" }),
    /** When a read last failed. */
    failedAt: timestamp("failed_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    check("notification_choices_object", sql`jsonb_typeof(${table.choices}) = 'object'`),
    check("notification_choices_muted", sql`cardinality(${table.muted}) <= 500`),
    check("notification_choices_muted_by", sql`cardinality(${table.mutedBy}) = cardinality(${table.muted})`),
  ],
);

/** How far this browser has marked the inbox seen, by when entries arrived. One row per Better Auth session id; the session row is not referenced. */
export const notificationSessionSeen = app.table("notification_session_seen", {
  sessionId: uuid("session_id").primaryKey(),
  seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }).notNull(),
});

/** How far every browser of this member has marked entries seen. It does not count for a notice about the account's security. */
export const notificationAccountSeen = app.table("notification_account_seen", {
  userId: uuid("user_id").primaryKey(),
  seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }).notNull(),
});

/**
 * A member's chat account: the opaque Matrix localpart drawn for them, never derived from the DID or handle, so a
 * Synapse key query cannot confirm who has chat. Keyed by DID because the contact lookup arrives by DID and the
 * backend role cannot see `auth.user`. `pending` until the first chat ticket, then `ready`; `locked` and `deleted`
 * follow the unset.sh account. `door_passkey` records whether the member has an unset.cc chat passkey.
 */
export const chatAccount = app.table(
  "chat_account",
  {
    did: did().primaryKey(),
    localpart: text().notNull(),
    state: text().notNull().default("pending"),
    doorPasskey: boolean("door_passkey").notNull().default(false),
    /** What the door last reported of the member's chat setup; ready is this plus a chat passkey (doorPasskey). */
    chatSetup: text("chat_setup").notNull().default("not_started"),
    /** The last "Delete chat history": a key copy from a session that started before it would bring old keys back. */
    historyDeletedAt: timestamp("history_deleted_at", {
      withTimezone: true,
      mode: "date",
    }),
    /** The last lost-everything key reset's ticket: chat partners are told for a while after it. */
    keyResetAt: timestamp("key_reset_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    unique("chat_account_localpart").on(table.localpart),
    check("chat_account_localpart_form", sql`${table.localpart} ~ '^[a-z0-9]{24}$'`),
    check("chat_account_state", sql`${table.state} IN ('pending', 'ready', 'locked', 'deleted')`),
    check("chat_account_setup", sql`${table.chatSetup} IN ('not_started', 'key_saved', 'needs_attention')`),
  ],
);

/**
 * The jtis of the chat door's signed lookups (contact and name) the API has accepted, so each envelope is used once.
 * A row is only kept until its envelope could no longer pass the time check; the burn deletes those as it goes.
 */
export const chatJti = app.table(
  "chat_jti",
  {
    jti: text().primaryKey(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (table) => [
    index("chat_jti_expires").on(table.expiresAt),
    check("chat_jti_form", sql`${table.jti} ~ '^[A-Za-z0-9_-]{16,64}$'`),
  ],
);

/**
 * unset.sh sessions that ended, whose chat devices the door has not yet confirmed ending (`end_sessions`). A trigger
 * on `auth.session` adds the row in the same transaction as any delete; the API retries from the hourly session
 * sweep and deletes the row when the door answers.
 */
export const chatSessionEnd = app.table("chat_session_end", {
  sessionId: uuid("session_id").primaryKey(),
  queuedAt: timestamp("queued_at", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
});

/**
 * An account whose unset.sh account was deleted, so people search stops listing it although its public profile record
 * may stay on its PDS, and in the index, for a while or for good. The one fact kept after an erasure (modules/account
 * erasure.ts), and only until its member signs up again and agrees to the terms (migration agreed_comes_back).
 */
export const erasedMember = app.table("erased_member", {
  did: did().primaryKey(),
  erasedAt: timestamp("erased_at", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
  /** What their plugins may have left was cleaned once more a day or later after `erasedAt`. */
  settled: boolean().notNull().default(false),
  /** The plugins they had installed, whose stored values that cleaning looks for; emptied once `settled`. */
  plugins: text()
    .array()
    .notNull()
    .default(sql`'{}'`),
});

/**
 * An erasure not yet confirmed finished: recorded before its first step, deleted once the retry finds the member's
 * Better Auth user gone, or when the account signs in again (apps/api libs/postgres/erased-members.ts). `since` is
 * when it began, so a user created later is never erased; `next_at` and `attempts` space out the retries.
 */
export const erasurePending = app.table(
  "erasure_pending",
  {
    did: did().primaryKey(),
    since: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    nextAt: timestamp("next_at", { withTimezone: true, mode: "date" }).notNull(),
    attempts: integer().notNull().default(0),
    /** "deletion" when the member asked, "abandoned" when the sign-up sweep queued it. */
    kind: text().notNull().default("deletion"),
    /** Whose account it is about, written by the database itself; null for one recorded before this was kept. */
    userId: uuid("user_id"),
  },
  (table) => [
    index("erasure_pending_next_at").on(table.nextAt),
    check("erasure_pending_kind", sql`${table.kind} IN ('deletion', 'abandoned')`),
  ],
);

/**
 * A change to fewer people that has not finished (apps/api shared/documents/narrowing.ts), written before any other effect:
 * outside reads take the stricter of `level` and the record. `card` is a card's record key, or empty for the whole
 * page. `own_level` is what the card's page entry gets, null to follow the page; `with_page` when the card only moved
 * because its page did. `version` changes with each ask. `source_cid` is the public version an unfinished change
 * started from; a `finished` row hides what the index has up to the repo revision `rev`. Two rows hold
 * nobody to anything and only carry a version: `/`, and `/ended` for the last time the member ended something with
 * someone. A third, `/sent`, keeps the head the last commit to the public repo was built on in `source_cid`. No card
 * content is kept.
 */
export const pageNarrowing = app.table(
  "page_narrowing",
  {
    did: did().notNull(),
    card: text().notNull(),
    level: text().notNull(),
    ownLevel: text("own_level"),
    withPage: boolean("with_page").notNull().default(false),
    version: uuid()
      .notNull()
      .default(sql`pg_catalog.gen_random_uuid()`),
    state: text().notNull().default("moving"),
    sourceCid: text("source_cid"),
    rev: text(),
    dueAt: timestamp("due_at", { withTimezone: true, mode: "date" }).notNull(),
    attempts: integer().notNull().default(0),
  },
  (table) => [
    primaryKey({ name: "page_narrowing_key", columns: [table.did, table.card] }),
    index("page_narrowing_due")
      .on(table.dueAt)
      .where(sql`${table.state} IN ('moving', 'settling')`),
    check("page_narrowing_state", sql`${table.state} IN ('moving', 'settling', 'conflict', 'finished')`),
    check("page_narrowing_card", sql`length(${table.card}) <= 512`),
  ],
);

/**
 * Who may work on one thing now, for work that calls other servers (apps/api work-lease.ts). `namespace` says what kind
 * of work and `key` on what, usually a member's DID. A holder has it until `expires_at`, by this database's clock.
 * `generation` comes from one sequence for the whole table, so it never repeats, also after a row was deleted.
 */
export const workLease = app.table(
  "work_lease",
  {
    namespace: integer().notNull(),
    key: text().notNull(),
    holder: uuid().notNull(),
    generation: bigint({ mode: "bigint" }).notNull().generatedAlwaysAsIdentity(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({ name: "work_lease_key", columns: [table.namespace, table.key] }),
    index("work_lease_expires").on(table.expiresAt),
  ],
);

/**
 * The PDQ hashes of picture files the known-abuse screen cleared (apps/api modules/image/found-pictures.ts), so that a
 * file is hashed once and a new list is asked without its picture. `file` is its SHA-256; no account is named. A row goes
 * a year after its picture was last looked at (`seen_on`).
 */
export const pictureHash = app.table(
  "picture_hash",
  {
    file: bytea().primaryKey(),
    pdqs: jsonb().notNull(),
    seenOn: date("seen_on")
      .notNull()
      .default(sql`CURRENT_DATE`),
  },
  (table) => [
    check("picture_hash_file", sql`length(${table.file}) = 32`),
    check(
      "picture_hash_pdqs",
      sql`CASE WHEN jsonb_typeof(${table.pdqs}) = 'array' THEN jsonb_array_length(${table.pdqs}) IN (1, 4) ELSE false END`,
    ),
    index("picture_hash_seen").on(table.seenOn),
  ],
);

/**
 * A page whose audiences may hold other copies than it says (apps/api modules/page/copies.ts), written before the
 * copies or their source change. `version` changes with each write, and only the publication that wrote it last ends it.
 * `unfit`: the pictures still in the repo whose files, by blob CID, are none we can keep, as they were last read.
 * `unread`: those of them the last try could not read.
 */
export const pageUnpublished = app.table("page_unpublished", {
  did: did().primaryKey(),
  unfit: text()
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  unread: text()
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  version: uuid()
    .notNull()
    .default(sql`pg_catalog.gen_random_uuid()`),
  since: timestamp({ withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
});

/**
 * Access a member has taken back and whose records may still say otherwise (apps/api modules/graph/ended.ts): written
 * before any of those records changes, and gone once they say the same. It only ever takes access away and never says
 * that two people are connected. `actor` asked for it about `other`; `version` names one ask. `attempt` is the
 * friendship it ends, once that is known, and `record` names the record they meant, by its time and request.
 *
 * An `admit_*` row is the other half: `other` is being put on a list of `actor`'s, so it stands from before that write
 * until the list was checked. It takes nothing away until an ending makes it `stale`. `attempt` is then when the follow
 * it is for was made.
 */
export const accessEnded = app.table(
  "access_ended",
  {
    actor: did().notNull(),
    other: did().notNull(),
    action: text().notNull(),
    version: uuid()
      .notNull()
      .default(sql`pg_catalog.gen_random_uuid()`),
    askedAt: timestamp("asked_at", { withTimezone: true, mode: "date" }).notNull(),
    state: text().notNull().default("pending"),
    attempt: text(),
    record: text(),
  },
  (table) => [
    primaryKey({ name: "access_ended_key", columns: [table.actor, table.other, table.action] }),
    index("access_ended_other").on(table.other, table.actor),
    check(
      "access_ended_action",
      sql`${table.action} IN ('remove_chosen', 'remove_follower', 'unfollow', 'end_friendship', 'block', 'admit_followers', 'admit_friends', 'admit_chosen')`,
    ),
    check("access_ended_record", sql`length(${table.record}) <= 512`),
    check("access_ended_state", sql`${table.state} IN ('pending', 'settling', 'conflict', 'stale')`),
    check("access_ended_attempt", sql`length(${table.attempt}) <= 128`),
  ],
);

/**
 * A member's standing as a new account (apps/api shared/trust.ts): limited, held by a report, restricted by a moderator,
 * or lifted. Only the resulting state is kept, never the ways that lifted it. `lifts_at` is seven days after they
 * joined; `checked_at` is when the ways were last looked at.
 */
export const graphDue = app.table("graph_due", {
  did: did().primaryKey(),
  dueAt: timestamp("due_at", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
  attempts: integer().notNull().default(0),
  // Where the last visit stopped in the member's inbox (apps/api modules/graph/inbox.ts). It names nobody who wrote there.
  place: text(),
  /** Since when the member is owed a visit, through every one that failed (apps/api graph-due.ts). */
  owedSince: timestamp("owed_since", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
  /** Changes with each ask and each visit, so a visit ends only the ask it began on. */
  version: uuid()
    .notNull()
    .default(sql`pg_catalog.gen_random_uuid()`),
  /** Visits begun since the last that got somewhere; `attempts` is above zero only while a failure is waited out. */
  tries: integer().notNull().default(0),
});

export const memberTrust = app.table(
  "member_trust",
  {
    did: did().primaryKey(),
    state: text().notNull(),
    liftsAt: timestamp("lifts_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true, mode: "date" }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [check("member_trust_state", sql`${table.state} IN ('limited', 'held', 'restricted', 'lifted')`)],
);

/**
 * A member's "Search and AI" choices (Settings › Privacy): whether search engines may list their public page, whether
 * named AI search crawlers may show it, and an optional title and description for results. It governs how the page
 * is served to crawlers, not who may read it, and is app data rather than a PDS record so the override is not
 * public before opt-in. No row means all off. Lengths are code points, as `char_length` counts them.
 */
export const discoverability = app.table(
  "discoverability",
  {
    did: did().primaryKey(),
    searchEngines: boolean("search_engines").notNull(),
    aiSearch: boolean("ai_search").notNull(),
    searchTitle: text("search_title"),
    searchDescription: text("search_description"),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (table) => [
    check(
      "discoverability_title",
      sql`${table.searchTitle} IS NULL OR (char_length(${table.searchTitle}) BETWEEN 1 AND 70 AND ${table.searchTitle} !~ '[[:cntrl:]]')`,
    ),
    check(
      "discoverability_description",
      sql`${table.searchDescription} IS NULL OR (char_length(${table.searchDescription}) BETWEEN 1 AND 200 AND ${table.searchDescription} !~ '[[:cntrl:]]')`,
    ),
  ],
);

/**
 * A member's installation of a plugin (apps/api modules/plugins): enabled or not, the Core operations they granted it,
 * and the author's DID they consented to (null on rows from before it was kept, filled at the next consent).
 * This row alone says what the plugin may do (apps/api libs/postgres/authorizer.ts).
 */
export const pluginInstallation = app.table(
  "plugin_installation",
  {
    did: did().notNull(),
    plugin: text().notNull(),
    enabled: boolean().notNull(),
    operations: jsonb().notNull(),
    author: text(),
    askAgain: boolean("ask_again").notNull().default(false),
    /** The consent no longer covers storing, and the member's data server has not been told to refuse what is on its way. */
    writesEnding: boolean("writes_ending").notNull().default(false),
    updatedAt: timestamp("updated_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.did, table.plugin] }),
    check("plugin_installation_plugin", sql`${table.plugin} ~ '^[a-z][a-z0-9-]{1,39}$'`),
    check("plugin_installation_operations", sql`jsonb_typeof(${table.operations}) = 'array'`),
  ],
);

/**
 * What plugins stored in a member's own data server and is being deleted there (ADR 0014), by the space's key. The row
 * is there from before the first delete until nothing is left; meanwhile no plugin writes there or is added.
 */
export const pluginDeletion = app.table(
  "plugin_deletion",
  {
    did: did().notNull(),
    space: text().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.did, table.space] }),
    check("plugin_deletion_space", sql`length(${table.space}) BETWEEN 1 AND 512`),
  ],
);

/**
 * Every time a plugin was approved, which is switching it on, or switched off for everyone (ADR 0014): the row with the
 * highest `change` is how it stands, and the rows together are the audit. `package` is the id of the one package that may
 * run, in every image; null while off. No row: nobody approved it here. An operator adds rows
 * (src/plugin-switch-cli.ts) as `plugin_operator`; no running service may, and none is changed or deleted. The key makes `change` count one by
 * one, so of two operators at once one is refused, never lost.
 */
export const pluginSwitch = app.table(
  "plugin_switch",
  {
    author: text().notNull(),
    plugin: text().notNull(),
    change: integer().notNull(),
    off: boolean().notNull(),
    package: text(),
    reason: text().notNull(),
    operator: text().notNull(),
    dbUser: text("db_user")
      .notNull()
      .default(sql`session_user`),
    at: timestamp({ withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.author, table.plugin, table.change] }),
    check("plugin_switch_author", sql`${table.author} ~ '^did:' AND length(${table.author}) <= 2048`),
    check("plugin_switch_plugin", sql`${table.plugin} ~ '^[a-z][a-z0-9-]{1,39}$'`),
    check("plugin_switch_change", sql`${table.change} > 0`),
    check(
      "plugin_switch_package",
      sql`${table.off} = (${table.package} IS NULL) AND ${table.package} ~ '^[0-9a-f]{64}$'`,
    ),
    check("plugin_switch_reason", sql`length(${table.reason}) BETWEEN 1 AND 500`),
    check("plugin_switch_operator", sql`length(${table.operator}) BETWEEN 1 AND 100`),
  ],
);

/**
 * When the database was restored from a backup (src/plugin-restore-cli.ts). A backup can be from before a plugin's first
 * row in `plugin_switch`, so after a restore a plugin with no row is off, wherever its package comes from.
 */
export const pluginRestore = app.table("plugin_restore", {
  at: timestamp({ withTimezone: true, mode: "date" }).primaryKey().defaultNow(),
});

/**
 * Who sees a member's page, as the permission decision holds it (apps/api libs/postgres/authorizer.ts): written before
 * a page is narrowed and after it is widened. The page record on the member's PDS is the choice itself; no row here
 * means their page is theirs alone. So does a row not `verified`: its level was copied from the index, or its member
 * just came back from an erasure, and the record has not confirmed it. `read_at` is when the level was read from the
 * record, or when its member came back; one read earlier never replaces it. A level copied from the index has none.
 */
export const profileLevel = app.table(
  "profile_level",
  {
    did: did().primaryKey(),
    visibility: text().notNull(),
    verified: boolean().notNull(),
    readAt: timestamp("read_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`'-infinity'`),
  },
  (table) => [check("profile_level_visibility", sql`${table.visibility} IN ('public', 'signed-in', 'owner-only')`)],
);

/**
 * The DID of each account that has signed in to unset.sh and still exists, from Better Auth's own table, so the API's
 * role learns that and nothing else of `auth`. Read-only: it is granted no write.
 */
export const member = app
  .view("member", { did: text().notNull() })
  .as(sql`SELECT "accountId" AS did FROM auth.account WHERE "providerId" = 'atproto'`);

/**
 * The DID of each of those who has not agreed to the terms since they signed in, and so is no reader with a member's
 * rights yet. It tells the API's role that much of `auth` and not when anybody agreed, or to what.
 */
export const awaitingAgreement = app.view("awaiting_agreement", { did: text().notNull() }).as(sql`
  SELECT a."accountId" AS did FROM auth.account a JOIN auth."user" u ON u.id = a."userId"
   WHERE a."providerId" = 'atproto' AND u."legalAcceptedAt" IS NULL`);

/**
 * Whose account is erased (`gone`) or being erased (`going`): the one place that reads both tables together. Reads ask
 * this. A write that names a member asks `app.hold_account` (migration account_leaving), which also keeps an erasure
 * from passing it. `going` ends with the erasure's rows: from then on nothing of theirs may be kept, finished or not.
 */
export const accountLeaving = app.view("account_leaving", { did: text().notNull(), state: text().notNull() }).as(sql`
  SELECT did, 'gone' AS state FROM app.erased_member
  UNION ALL
  SELECT p.did, 'going' FROM app.erasure_pending p
   WHERE NOT EXISTS (SELECT 1 FROM app.erased_member e WHERE e.did = p.did)`);

/** The chat door's own tables (apps/chat-door), read and written only by its role `door`. */
const door = pgSchema("door");

/**
 * One member signed in on one browser: the browser as sha256 of the door cookie's random bytes, so a row is not a
 * cookie; the chat device the door drew for it; the id of the sign-in it holds now (`session_id`, which a renew
 * compares); the unset.sh session reference that signed it in, so Log out can name it; and the storage lock key of
 * the device's local key store, sealed to this row.
 */
export const doorBrowser = door.table(
  "browser",
  {
    id: uuid()
      .primaryKey()
      .default(sql`pg_catalog.gen_random_uuid()`),
    browserHash: bytea("browser_hash").notNull(),
    did: did().notNull(),
    localpart: text().notNull(),
    deviceId: text("device_id").notNull(),
    sessionId: text("session_id").notNull(),
    sessionRef: text("session_ref").notNull(),
    lockKey: sealed("lock_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    // DID first, so the member's rows (the count, a later erasure) are found through this constraint's index.
    unique("browser_member").on(table.did, table.browserHash),
    unique("browser_device").on(table.deviceId),
    // unset.sh's Log out names its session (`end_sessions`); erasing an account names its localpart.
    index("browser_session_ref").on(table.sessionRef),
    index("browser_localpart").on(table.localpart),
    check("browser_hash_length", sql`octet_length(${table.browserHash}) = 32`),
    check("browser_localpart_form", sql`${table.localpart} ~ '^[a-z0-9]{24}$'`),
    check("browser_device_form", sql`${table.deviceId} ~ '^[A-Z0-9]{16}$'`),
    check("browser_session_form", sql`${table.sessionId} ~ '^[0-9A-HJKMNP-TV-Z]{26}$'`),
    check("browser_session_ref_form", sql`${table.sessionRef} ~ '^[A-Za-z0-9_-]{43}$'`),
  ],
);

/** Which browser runs an account's recovery-key setup, and until when: at most one at a time. */
export const doorChatSetup = door.table(
  "chat_setup",
  {
    localpart: text().primaryKey(),
    browserId: uuid("browser_id").notNull(),
    claimedUntil: timestamp("claimed_until", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "chat_setup_browser",
      columns: [table.browserId],
      foreignColumns: [doorBrowser.id],
    }).onDelete("cascade"),
  ],
);

/**
 * A browser's pushkey, kept as its sha256, and the last count of conversations with new messages Synapse pushed for
 * it. No message, sender or room: Synapse sends counts only (`include_content: false`).
 */
export const doorPush = door.table(
  "push",
  {
    browserId: uuid("browser_id").primaryKey(),
    keySha256: bytea("key_sha256").notNull(),
    unread: integer(),
    at: timestamp({ withTimezone: true, mode: "date" }),
  },
  (table) => [
    foreignKey({
      name: "push_browser",
      columns: [table.browserId],
      foreignColumns: [doorBrowser.id],
    }).onDelete("cascade"),
    unique("push_key").on(table.keySha256),
    check("push_key_length", sql`octet_length(${table.keySha256}) = 32`),
    check("push_unread", sql`${table.unread} IS NULL OR ${table.unread} >= 0`),
  ],
);

/** The jtis of the sign-in tickets the door redeemed, kept until the ticket could no longer pass anyway. */
export const doorJti = door.table(
  "jti",
  {
    jti: text().primaryKey(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (table) => [check("jti_form", sql`${table.jti} ~ '^[A-Za-z0-9_-]{16,64}$'`)],
);

/**
 * A passkey that unlocks a member's chat, and the member's recovery key wrapped by the browser with a key only that
 * passkey's PRF output gives (AES-GCM; null when the passkey has no PRF). The door never sees the PRF output, so it
 * cannot open what it keeps. `rp` `door`: the door's own unset.cc chat passkey, with its COSE public key and
 * signature counter, which the door checks at sign-in. `web`: the member's unset.sh passkey, whose key and counter
 * stay with the API, which checks it.
 */
export const doorPasskey = door.table(
  "passkey",
  {
    credentialId: text("credential_id").primaryKey(),
    localpart: text().notNull(),
    rp: text().notNull().default("door"),
    publicKey: bytea("public_key"),
    signCount: bigint("sign_count", { mode: "number" }).notNull(),
    wrappedKey: bytea("wrapped_key"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    /** The last sign-in it opened, for the member's Security settings. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    check(
      "passkey_credential_form",
      sql`${table.credentialId} ~ '^[A-Za-z0-9_-]+$' AND length(${table.credentialId}) BETWEEN 16 AND 1366`,
    ),
    // The member's passkeys: listed for Security settings, counted, and all removed on erasure.
    index("passkey_localpart").on(table.localpart),
    check("passkey_localpart_form", sql`${table.localpart} ~ '^[a-z0-9]{24}$'`),
    check("passkey_sign_count", sql`${table.signCount} >= 0`),
    check("passkey_wrapped_length", sql`octet_length(${table.wrappedKey}) BETWEEN 29 AND 1024`),
    check(
      "passkey_rp",
      sql`${table.rp} IN ('door', 'web') AND (${table.rp} = 'door') = (${table.publicKey} IS NOT NULL)`,
    ),
  ],
);

/**
 * A passkey's wrapped recovery key kept after a new recovery key replaced it (Alex 2026-12-12): the passkey no longer
 * signs in, but it can still open the old key, and with it the messages that key locked (an archived vault). One row
 * per passkey and reset, so a passkey kept through two resets opens both old keys. Deleted with the member's message
 * history, with that passkey from Security settings, and at erasure.
 */
export const doorRetiredPasskey = door.table(
  "retired_passkey",
  {
    id: uuid()
      .primaryKey()
      .default(sql`pg_catalog.gen_random_uuid()`),
    credentialId: text("credential_id").notNull(),
    localpart: text().notNull(),
    rp: text().notNull(),
    publicKey: bytea("public_key"),
    signCount: bigint("sign_count", { mode: "number" }).notNull(),
    wrappedKey: bytea("wrapped_key").notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    index("retired_passkey_member").on(table.localpart, table.credentialId),
    check(
      "retired_passkey_credential_form",
      sql`${table.credentialId} ~ '^[A-Za-z0-9_-]+$' AND length(${table.credentialId}) BETWEEN 16 AND 1366`,
    ),
    check("retired_passkey_localpart_form", sql`${table.localpart} ~ '^[a-z0-9]{24}$'`),
    check("retired_passkey_sign_count", sql`${table.signCount} >= 0`),
    check("retired_passkey_wrapped_length", sql`octet_length(${table.wrappedKey}) BETWEEN 29 AND 1024`),
    check(
      "retired_passkey_rp",
      sql`${table.rp} IN ('door', 'web') AND (${table.rp} = 'door') = (${table.publicKey} IS NOT NULL)`,
    ),
  ],
);

/** The one challenge a browser may open its member's retired passkeys with, for five minutes. */
export const doorRetiredChallenge = door.table(
  "retired_challenge",
  {
    browserId: uuid("browser_id").primaryKey(),
    challenge: bytea().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "retired_challenge_browser",
      columns: [table.browserId],
      foreignColumns: [doorBrowser.id],
    }).onDelete("cascade"),
    check("retired_challenge_length", sql`octet_length(${table.challenge}) = 32`),
  ],
);

/**
 * The PRF salt a member's unset.sh passkey unlocks chat with: 32 random bytes, sealed to the member (packages/seal).
 * An unset.sh page can ask that passkey for any salt, so this one is kept from it: only a chat page holding a live
 * sign-in for the member is given it.
 */
export const doorPrfSalt = door.table(
  "prf_salt",
  {
    localpart: text().primaryKey(),
    salt: sealed().notNull(),
  },
  (table) => [check("prf_salt_localpart_form", sql`${table.localpart} ~ '^[a-z0-9]{24}$'`)],
);

/** The one challenge a browser may register a chat passkey with, drawn at its sign-in and good until `expires_at`. */
export const doorPasskeyChallenge = door.table(
  "passkey_challenge",
  {
    browserId: uuid("browser_id").primaryKey(),
    challenge: bytea().notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "passkey_challenge_browser",
      columns: [table.browserId],
      foreignColumns: [doorBrowser.id],
    }).onDelete("cascade"),
    check("passkey_challenge_length", sql`octet_length(${table.challenge}) = 32`),
  ],
);

/**
 * The AppView's index (the API's indexer process, `apps/api/src/indexer.ts`): a derived copy of members' public sh.unset records, as Tap delivered them from
 * their repos, written only by role `indexer` and read by `backend`. Never authoritative: the PDS is, and the index can
 * be dropped and filled again from Tap.
 */
const appview = pgSchema("appview");

/** One public record, at the newest repo revision seen for it (a replayed older event changes nothing). */
export const appviewRecord = appview.table(
  "record",
  {
    did: did().notNull(),
    collection: text().notNull(),
    rkey: text().notNull(),
    cid: text().notNull(),
    rev: text().notNull(),
    value: jsonb().notNull(),
    indexedAt: timestamp("indexed_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    /** It may be deleted: Tap sent it after a newer delete (`deletion`), so nobody is shown it before its PDS was asked. */
    unconfirmed: boolean().notNull().default(false),
    /**
     * The revision from which on this version is known to have been here without a break. `rev` moves on as its PDS is
     * asked again; this does not. Null while it is unconfirmed.
     */
    sinceRev: text("since_rev"),
    /** Tap saw it written at `since_rev`. A version only found in the repo can be an old one, as in one that was put back. */
    seenLive: boolean("seen_live").notNull().default(false),
  },
  (table) => [
    primaryKey({
      name: "record_key",
      columns: [table.did, table.collection, table.rkey],
    }),
    index("record_unconfirmed")
      .on(table.did)
      .where(sql`${table.unconfirmed}`),
  ],
);

/**
 * The revision of the last delete seen in each account's repo, by which an older write that comes late is known (apps/api
 * appview-ingest.ts). It only rises. It says nothing of what was deleted, only roughly when something was, and goes with
 * the account's erasure.
 */
export const appviewDeletion = appview.table("deletion", {
  did: did().primaryKey(),
  rev: text().notNull(),
});

/**
 * An account Tap reported: its handle and whether its host still serves it (deactivated, taken down, deleted).
 * `check_due_at` is set while an inactive account's PDS is still to be asked whether it is active again.
 */
export const appviewAccount = appview.table(
  "account",
  {
    did: did().primaryKey(),
    handle: text(),
    active: boolean().notNull(),
    status: text().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    checkDueAt: timestamp("check_due_at", { withTimezone: true, mode: "date" }),
    checkAttempts: integer("check_attempts").notNull().default(0),
  },
  (table) => [
    index("account_check_due")
      .on(table.checkDueAt)
      .where(sql`${table.checkDueAt} IS NOT NULL`),
  ],
);

/**
 * Whose turn it is to write what a channel sends: the newest. A write of an earlier turn is refused (apps/api
 * appview-ingest.ts).
 */
export const appviewReaderTurn = appview.table("reader_turn", {
  channel: text().primaryKey(),
  turn: bigint({ mode: "bigint" }).notNull(),
});

/**
 * How far the pass that has every account compared with its PDS has come (apps/api index-comparison.ts), so that one cut
 * off is gone on with. No row once it went through.
 */
export const appviewComparison = appview.table("comparison", {
  pass: text().primaryKey(),
  did: did().notNull(),
});

/**
 * When the last pass over everyone began and ended, what it put right, and since when another is wanted (apps/api
 * comparison-pass.ts), so that passes keep apart whichever copy of the API does them. No DID.
 */
export const appviewComparisonPass = appview.table("comparison_pass", {
  pass: text().primaryKey(),
  wantedAt: timestamp("wanted_at", { withTimezone: true, mode: "date" }),
  beganAt: timestamp("began_at", { withTimezone: true, mode: "date" }),
  endedAt: timestamp("ended_at", { withTimezone: true, mode: "date" }),
  corrected: integer().notNull().default(0),
});

/**
 * Accounts to be compared with their PDS out of turn (apps/api index-comparison.ts), as the index may hold something
 * they deleted: Tap sent an older write late, or read their repo afresh. `version` changes with each ask, so a comparison
 * ends only what it began after. The row goes with a comparison that went through.
 */
export const appviewComparisonDue = appview.table(
  "comparison_due",
  {
    did: did().primaryKey(),
    dueAt: timestamp("due_at", { withTimezone: true, mode: "date" }).notNull(),
    attempts: integer().notNull().default(0),
    version: uuid()
      .notNull()
      .default(sql`pg_catalog.gen_random_uuid()`),
  },
  (table) => [index("comparison_due_at").on(table.dueAt)],
);

/**
 * Members who deleted their account, for what Tap keeps of their repo (apps/api left-repos.ts). `backend` writes the row
 * with the deletion. While they are gone it is due when `removed_at` is null or Tap has sent something of the repo
 * since. Once they are back Tap is told to follow the repo, at `added_at`, and the row goes when it does. `left_at`
 * tells one deletion from the next. A member of whom the index misses a record has a row too, as if they were back.
 */
export const appviewLeftRepo = appview.table("left_repo", {
  did: did().primaryKey(),
  seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
  removedAt: timestamp("removed_at", { withTimezone: true, mode: "date" }),
  leftAt: timestamp("left_at", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
  addedAt: timestamp("added_at", { withTimezone: true, mode: "date" }),
});

export const appviewPageChange = appview.table("page_change", {
  did: did().primaryKey(),
  dueAt: timestamp("due_at", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
  attempts: integer().notNull().default(0),
  /** The first of the tries in a row that could not read the page; null once one could. A new change leaves it. */
  unreadSince: timestamp("unread_since", { withTimezone: true, mode: "date" }),
  /**
   * `due_at` as it was when a try found that only the member's sign-in is missing. Any other time there, or none, means
   * that something was asked for or tried since.
   */
  signInAwaited: timestamp("sign_in_awaited", { withTimezone: true, mode: "date" }),
  /** Since when something is owed to the page, through every try (apps/api page-changes.ts). */
  owedSince: timestamp("owed_since", { withTimezone: true, mode: "date" })
    .notNull()
    .default(sql`now()`),
  /** Changes with each ask and each try, so a try ends only the change it began on. */
  version: uuid()
    .notNull()
    .default(sql`pg_catalog.gen_random_uuid()`),
});

/**
 * Evidence packages for a known-abuse picture match (apps/api modules/image/evidence.ts), apart from member data and
 * outside account deletion. `backend` may insert a package and read or change `unreported` and its next try, nothing
 * else of one: the account a match is still to be reported for (apps/api wiring/evidence-reports.ts), sealed to the
 * package's id, and null once the moderators' service took the report or where there is none. The
 * `evidence_reader` group asks for one with `evidence.ask`, which logs it, and reads it with `evidence.read` once that line
 * is committed. Packages are destroyed 21 days (504 hours) after the police were notified unless a court order holds them longer.
 */
const evidence = pgSchema("evidence");

export const evidencePackage = evidence.table(
  "package",
  {
    id: uuid().primaryKey(),
    sealed: text().notNull(),
    manifest: jsonb().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    notifiedAt: timestamp("notified_at", { withTimezone: true, mode: "date" }),
    heldUntil: timestamp("held_until", { withTimezone: true, mode: "date" }),
    unreported: jwe(),
    /** Not before the first report, sent as the package is kept, has had its time. */
    reportNextAt: timestamp("report_next_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now() + interval '5 minutes'`),
    reportTries: integer("report_tries").notNull().default(0),
  },
  (table) => [
    check("package_sealed", sql`${table.sealed} ~ '^b1\\.[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]+$'`),
    check("package_manifest", sql`jsonb_typeof(${table.manifest}) = 'object'`),
  ],
);

/**
 * Who asked for a package, or changed one, and why; an `open` line is committed before the package can be read. `who` is
 * the database login, and `askedIn` the transaction that wrote the line. Where `askedIn` is null, `who` is `retention` for
 * the sweep, or, on a line from before 2026-12-23, the name the reader gave. An action that ends in `_attempt` changed nothing; on a
 * line from before then the other words do not say whether it did.
 */
export const evidenceAccess = evidence.table(
  "access",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    packageId: uuid("package_id").notNull(),
    at: timestamp({ withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    who: text().notNull(),
    reason: text().notNull(),
    action: text().notNull(),
    askedIn: transactionId("asked_in"),
  },
  (table) => [
    check(
      "access_action",
      sql`${table.action} IN ('open', 'notified', 'held', 'dismissed', 'destroyed', 'notify_attempt', 'hold_attempt', 'dismiss_attempt')`,
    ),
    check("access_who", sql`length(${table.who}) BETWEEN 1 AND 200`),
    check("access_reason", sql`length(${table.reason}) BETWEEN 1 AND 2000`),
  ],
);
