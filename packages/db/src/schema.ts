// The `app` schema's tables, as migrations 0005 and later create them. Drizzle Kit reads this file through
// apps/api/drizzle.config.ts and writes each change's migration into apps/api, which still applies them.
import { pgSchema, text, timestamp } from "drizzle-orm/pg-core";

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
