// Better Auth's tables as the migrations build them (0006 to 0008). `bun run auth:generate` writes the columns, and
// `bun run auth:check` checks them, but its output differs from the database in ways that matter, so the generated
// file is edited here and must be re-edited after a regeneration: `timestamp` columns are `timestamptz` with
// `withTimezone` (the no-time-zone codec ignores the offset), defaults and NOT NULL follow the migrations, and
// constraint and index names, the foreign keys (including `session.did` to `app.oauth_session`) and the checks are
// declared. src/adapters/postgres/schema-catalog.integration.test.ts compares this file with the migrated database
// and fails when they drift, in either direction.
import { oauthSession } from "@unset-sh/db";
import { defineRelationsPart, sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const authSchema = pgSchema("auth");

const tz = (name: string) => timestamp(name, { withTimezone: true });
const now = sql`CURRENT_TIMESTAMP`;

export const user = authSchema.table(
  "user",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("emailVerified").notNull(),
    image: text("image"),
    createdAt: tz("createdAt").default(now).notNull(),
    updatedAt: tz("updatedAt")
      .default(now)
      .$onUpdate(() => new Date())
      .notNull(),
    emailCheckedAt: tz("emailCheckedAt"),
    legalTerms: text("legalTerms"),
    legalPrivacy: text("legalPrivacy"),
    legalAcceptedAt: tz("legalAcceptedAt"),
    twoFactorEnabled: boolean("twoFactorEnabled").default(true).notNull(),
    securityEmail: text("securityEmail"),
    securityEmailVerifiedAt: tz("securityEmailVerifiedAt"),
  },
  (table) => [
    unique("user_email_key").on(table.email),
    check("user_twoFactorEnabled_check", sql`${table.twoFactorEnabled}`),
    check("user_securityEmail_check", sql`char_length(${table.securityEmail}) BETWEEN 3 AND 254`),
    check("user_email_check", sql`${table.email} ~ '^[0-9a-f]{64}@did\\.invalid$'`),
  ],
);

export const session = authSchema.table(
  "session",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    expiresAt: tz("expiresAt").notNull(),
    token: text("token").notNull(),
    createdAt: tz("createdAt").default(now).notNull(),
    updatedAt: tz("updatedAt")
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ipAddress"),
    userAgent: text("userAgent"),
    userId: uuid("userId").notNull(),
    did: text("did").notNull(),
  },
  (table) => [
    unique("session_token_key").on(table.token),
    foreignKey({ name: "session_userId_fkey", columns: [table.userId], foreignColumns: [user.id] }).onDelete("cascade"),
    foreignKey({ name: "session_did_fkey", columns: [table.did], foreignColumns: [oauthSession.did] }).onDelete(
      "cascade",
    ),
    index("session_user_id_idx").on(table.userId),
    index("session_did_idx").on(table.did),
    check("session_ipAddress_check", sql`${table.ipAddress} IS NULL OR ${table.ipAddress} = ''`),
  ],
);

export const account = authSchema.table(
  "account",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    accountId: text("accountId").notNull(),
    providerId: text("providerId").notNull(),
    userId: uuid("userId").notNull(),
    accessToken: text("accessToken"),
    refreshToken: text("refreshToken"),
    idToken: text("idToken"),
    accessTokenExpiresAt: tz("accessTokenExpiresAt"),
    refreshTokenExpiresAt: tz("refreshTokenExpiresAt"),
    scope: text("scope"),
    password: text("password"),
    createdAt: tz("createdAt").default(now).notNull(),
    updatedAt: tz("updatedAt")
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    unique("account_providerId_accountId_key").on(table.providerId, table.accountId),
    foreignKey({ name: "account_userId_fkey", columns: [table.userId], foreignColumns: [user.id] }).onDelete("cascade"),
    index("account_user_id_idx").on(table.userId),
    check("account_providerId_check", sql`${table.providerId} = 'atproto'`),
    check("account_accessToken_check", sql`${table.accessToken} IS NULL`),
    check("account_refreshToken_check", sql`${table.refreshToken} IS NULL`),
    check("account_idToken_check", sql`${table.idToken} IS NULL`),
    check("account_password_check", sql`${table.password} IS NULL`),
  ],
);

export const verification = authSchema.table(
  "verification",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: tz("expiresAt").notNull(),
    createdAt: tz("createdAt").default(now).notNull(),
    updatedAt: tz("updatedAt")
      .default(now)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const twoFactor = authSchema.table(
  "twoFactor",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backupCodes").notNull(),
    userId: uuid("userId").notNull(),
    verified: boolean("verified").default(true).notNull(),
    failedVerificationCount: integer("failedVerificationCount").default(0).notNull(),
    lockedUntil: tz("lockedUntil"),
  },
  (table) => [
    unique("twoFactor_userId_key").on(table.userId),
    foreignKey({ name: "twoFactor_userId_fkey", columns: [table.userId], foreignColumns: [user.id] }).onDelete(
      "cascade",
    ),
  ],
);

export const passkey = authSchema.table(
  "passkey",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    name: text("name"),
    publicKey: text("publicKey").notNull(),
    userId: uuid("userId").notNull(),
    credentialID: text("credentialID").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("deviceType").notNull(),
    backedUp: boolean("backedUp").notNull(),
    transports: text("transports"),
    createdAt: tz("createdAt").default(now),
    aaguid: text("aaguid"),
  },
  (table) => [
    unique("passkey_credentialID_key").on(table.credentialID),
    foreignKey({ name: "passkey_userId_fkey", columns: [table.userId], foreignColumns: [user.id] }).onDelete("cascade"),
    index("passkey_userId_idx").on(table.userId),
    check("passkey_counter_check", sql`${table.counter} >= 0`),
    check("passkey_deviceType_check", sql`${table.deviceType} IN ('singleDevice', 'multiDevice')`),
  ],
);

export const authRelations = defineRelationsPart(
  { user, session, account, verification, twoFactor, passkey },
  (r) => ({
    user: {
      sessions: r.many.session({
        from: r.user.id,
        to: r.session.userId,
      }),
      accounts: r.many.account({
        from: r.user.id,
        to: r.account.userId,
      }),
      twoFactors: r.many.twoFactor({
        from: r.user.id,
        to: r.twoFactor.userId,
      }),
      passkeys: r.many.passkey({
        from: r.user.id,
        to: r.passkey.userId,
      }),
    },
    session: {
      user: r.one.user({
        from: r.session.userId,
        to: r.user.id,
      }),
    },
    account: {
      user: r.one.user({
        from: r.account.userId,
        to: r.user.id,
      }),
    },
    twoFactor: {
      user: r.one.user({
        from: r.twoFactor.userId,
        to: r.user.id,
      }),
    },
    passkey: {
      user: r.one.user({
        from: r.passkey.userId,
        to: r.user.id,
      }),
    },
  }),
);
