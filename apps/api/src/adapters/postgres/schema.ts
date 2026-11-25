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
