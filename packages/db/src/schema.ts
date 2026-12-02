// The `app` schema's tables, as migrations 0005 and later create them. Drizzle Kit reads this file through
// apps/api/drizzle.config.ts and writes each change's migration into apps/api, which still applies them.
import { sql } from "drizzle-orm";
import { boolean, check, customType, index, pgSchema, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const app = pgSchema("app");

// The domains migrations 0003 and 0004 create in schema `types`. Their checks live in the database; the column type
// is the domain's name, so a column that holds a DID or a seal envelope is found by type in pg_catalog.
const did = customType<{ data: string }>({ dataType: () => "types.did" });
const sealed = customType<{ data: string }>({ dataType: () => "types.sealed" });

export const oauthState = app.table("oauth_state", {
  key: text().primaryKey(),
  sealed: sealed().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
});

export const oauthSession = app.table("oauth_session", {
  did: did().primaryKey(),
  sealed: sealed().notNull(),
  clientKid: text("client_kid").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
});

/**
 * One inbox row. Keyed by Better Auth's user
 * id, which never leaves the API. There is no foreign key to `auth.user`: the `backend` role cannot see the `auth`
 * schema. A later member-erasure path has to delete these rows itself. No text a person typed is stored.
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
    dedupeKey: text("dedupe_key"),
    olderSessionsOnly: boolean("older_sessions_only").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
    seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    uniqueIndex("notification_user_dedupe").on(table.userId, table.dedupeKey),
    index("notification_user_created").on(table.userId, table.createdAt.desc()),
    check("notification_reason", sql`${table.reason} IN ('sign_in')`),
    check("notification_topic", sql`${table.topic} IS NULL OR length(${table.topic}) BETWEEN 1 AND 64`),
    check("notification_dedupe_key", sql`${table.dedupeKey} IS NULL OR length(${table.dedupeKey}) BETWEEN 1 AND 128`),
  ],
);

/** How far this browser has marked the inbox seen. One row per Better Auth session id; the session row is not referenced. */
export const notificationSessionSeen = app.table("notification_session_seen", {
  sessionId: uuid("session_id").primaryKey(),
  seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }).notNull(),
});

/** How far every browser of this member has marked ordinary entries seen. Sign-in alerts keep their own `seen_at`. */
export const notificationAccountSeen = app.table("notification_account_seen", {
  userId: uuid("user_id").primaryKey(),
  seenAt: timestamp("seen_at", { withTimezone: true, mode: "date" }).notNull(),
});

/**
 * A member's chat account: the opaque Matrix localpart drawn for them, never derived from the DID or handle, so a
 * Synapse key query cannot confirm who has chat. Keyed by DID, as `oauth_session` is: the contact lookup arrives by DID
 * and the backend role cannot see `auth.user`. `pending` until chat-admin has created the account, then `ready`;
 * `locked` and `deleted` follow the unset.sh account.
 */
export const chatAccount = app.table(
  "chat_account",
  {
    did: did().primaryKey(),
    localpart: text().notNull(),
    state: text().notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .default(sql`now()`),
  },
  (table) => [
    unique("chat_account_localpart").on(table.localpart),
    check("chat_account_localpart_form", sql`${table.localpart} ~ '^[a-z0-9]{24}$'`),
    check("chat_account_state", sql`${table.state} IN ('pending', 'ready', 'locked', 'deleted')`),
  ],
);
