// The product's database schema and the Drizzle helpers every app that talks to Postgres uses (Alex, 2026-11-24:
// "product schema/queries in packages/db", shared by the api, the worker and later apps). Better Auth's tables stay in
// apps/api, which owns sign-in. Each app keeps its own pool, roles and settings.
export { compile, createDb, type Db, type Pool, ping } from "./db.ts";
export * as schema from "./schema.ts";
export { notification, notificationAccountSeen, notificationSessionSeen, oauthSession, oauthState } from "./schema.ts";
