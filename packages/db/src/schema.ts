// The `app` schema's tables, as migrations 0005 and later create them. Drizzle Kit reads this file through
// apps/api/drizzle.config.ts and writes each change's migration into apps/api, which still applies them.
import { sql } from "drizzle-orm";
import { boolean, check, index, pgSchema, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const app = pgSchema("app");

export const oauthState = app.table("oauth_state", {
  key: text().primaryKey(),
  sealed: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
});

export const oauthSession = app.table("oauth_session", {
  did: text().primaryKey(),
  sealed: text().notNull(),
  clientKid: text("client_kid").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull(),
});

/**
 * One inbox row (Undefined6799/unset@8139537 domains/notifications, ADR 0079 and 0081). Keyed by Better Auth's user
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
