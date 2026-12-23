// The product's database schema and the Drizzle helpers every app that talks to Postgres uses. Better Auth's tables stay in
// apps/api, which owns sign-in. Each app keeps its own pool, roles and settings.
export { compile, createDb, type Db, type Pool, ping, type Refusal, refusalOf, sqlstateOf, type Tx } from "./db.ts";
export {
  appviewAccount,
  appviewComparisonDue,
  appviewDeletion,
  appviewRecord,
  chatAccount,
  chatJti,
  erasedMember,
  groupGrant,
  notification,
  notificationAccountSeen,
  notificationChoices,
  notificationEvent,
  notificationSessionSeen,
  oauthSession,
  oauthState,
  replacedGrant,
} from "./schema.ts";
