// The product's database schema and the Drizzle helpers every app that talks to Postgres uses. Better Auth's tables stay in
// apps/api, which owns sign-in. Each app keeps its own pool, roles and settings.
export { migrationsDir } from "./migrations-dir.ts";
export { compile, createDb, type Db, type Pool, ping } from "./db.ts";
export {
  appviewAccount,
  appviewRecord,
  chatAccount,
  chatJti,
  erasedMember,
  groupGrant,
  notification,
  notificationAccountSeen,
  notificationSessionSeen,
  oauthSession,
  oauthState,
} from "./schema.ts";
