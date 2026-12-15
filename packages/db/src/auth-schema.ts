// Better Auth's tables as the migrations build them (0006 to 0008, and agent_oauth for the MCP server's). `bun run auth:generate` (apps/api) writes the columns, and
// `bun run auth:check` checks them, but its output differs from the database in ways that matter, so the generated
// file is edited here and must be re-edited after a regeneration: `timestamp` columns are `timestamptz` with
// `withTimezone` (the no-time-zone codec ignores the offset), defaults and NOT NULL follow the migrations, and
// constraint and index names, the foreign keys (including `session.did` to `app.oauth_session`) and the checks are
// declared. apps/api/src/libs/postgres/schema-catalog.integration.test.ts compares this file with the migrated database
// and fails when they drift, in either direction.
import { oauthSession } from "./schema.ts";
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
  jsonb,
  unique,
  uniqueIndex,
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
    check(
      "session_ipAddress_check",
      sql`${table.ipAddress} IS NULL OR ${table.ipAddress} = '' OR char_length(${table.ipAddress}) <= 39`,
    ),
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

export const jwks = authSchema.table("jwks", {
  id: uuid("id")
    .default(sql`pg_catalog.gen_random_uuid()`)
    .primaryKey(),
  publicKey: text("publicKey").notNull(),
  privateKey: text("privateKey").notNull(),
  createdAt: tz("createdAt").notNull(),
  expiresAt: tz("expiresAt"),
  alg: text("alg"),
  crv: text("crv"),
});

export const oauthClient = authSchema.table(
  "oauthClient",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    clientId: text("clientId").notNull(),
    clientSecret: text("clientSecret"),
    clientDiscoveryId: text("clientDiscoveryId"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skipConsent"),
    enableEndSession: boolean("enableEndSession"),
    subjectType: text("subjectType"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("clientCredentialsScopes").array().default([]),
    userId: uuid("userId").references(() => user.id, { name: "oauthClient_userId_user_id_fkey", onDelete: "cascade" }),
    createdAt: tz("createdAt"),
    updatedAt: tz("updatedAt"),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("softwareId"),
    softwareVersion: text("softwareVersion"),
    softwareStatement: text("softwareStatement"),
    redirectUris: text("redirectUris").array().notNull(),
    postLogoutRedirectUris: text("postLogoutRedirectUris").array(),
    backchannelLogoutUri: text("backchannelLogoutUri"),
    backchannelLogoutSessionRequired: boolean("backchannelLogoutSessionRequired"),
    tokenEndpointAuthMethod: text("tokenEndpointAuthMethod"),
    applicationType: text("applicationType"),
    jwks: text("jwks"),
    jwksUri: text("jwksUri"),
    grantTypes: text("grantTypes").array(),
    responseTypes: text("responseTypes").array(),
    requirePKCE: boolean("requirePKCE"),
    dpopBoundAccessTokens: boolean("dpopBoundAccessTokens").default(false),
    referenceId: text("referenceId"),
    metadata: jsonb("metadata"),
  },
  (table) => [unique("oauthClient_clientId_key").on(table.clientId), index("oauthClient_userId_idx").on(table.userId)],
);

export const oauthResource = authSchema.table(
  "oauthResource",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    identifier: text("identifier").notNull(),
    name: text("name").notNull(),
    accessTokenTtl: integer("accessTokenTtl"),
    refreshTokenTtl: integer("refreshTokenTtl"),
    signingAlgorithm: text("signingAlgorithm"),
    signingKeyId: text("signingKeyId"),
    allowedScopes: text("allowedScopes").array(),
    customClaims: jsonb("customClaims"),
    dpopBoundAccessTokensRequired: boolean("dpopBoundAccessTokensRequired").default(false),
    disabled: boolean("disabled").default(false),
    createdAt: tz("createdAt"),
    updatedAt: tz("updatedAt"),
    policyVersion: integer("policyVersion").default(1),
    metadata: jsonb("metadata"),
  },
  (table) => [unique("oauthResource_identifier_key").on(table.identifier)],
);

export const oauthClientResource = authSchema.table(
  "oauthClientResource",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, {
        name: "oauthClientResource_clientId_oauthClient_clientId_fkey",
        onDelete: "cascade",
      }),
    resourceId: text("resourceId")
      .notNull()
      .references(() => oauthResource.identifier, {
        name: "oauthClientResource_resourceId_oauthResource_identifier_fkey",
        onDelete: "cascade",
      }),
    metadata: jsonb("metadata"),
    createdAt: tz("createdAt"),
  },
  (table) => [
    uniqueIndex("oauthClientResource_clientId_resourceId_uidx").on(table.clientId, table.resourceId),
    index("oauthClientResource_clientId_idx").on(table.clientId),
    index("oauthClientResource_resourceId_idx").on(table.resourceId),
  ],
);

export const oauthRefreshToken = authSchema.table(
  "oauthRefreshToken",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    token: text("token").notNull(),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, {
        name: "oauthRefreshToken_clientId_oauthClient_clientId_fkey",
        onDelete: "cascade",
      }),
    sessionId: uuid("sessionId").references(() => session.id, {
      name: "oauthRefreshToken_sessionId_session_id_fkey",
      onDelete: "set null",
    }),
    userId: uuid("userId")
      .notNull()
      .references(() => user.id, { name: "oauthRefreshToken_userId_user_id_fkey", onDelete: "cascade" }),
    referenceId: text("referenceId"),
    authorizationCodeId: text("authorizationCodeId"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requestedUserInfoClaims").array(),
    expiresAt: tz("expiresAt"),
    createdAt: tz("createdAt"),
    revoked: tz("revoked"),
    rotatedAt: tz("rotatedAt"),
    rotationReplayResponse: text("rotationReplayResponse"),
    rotationReplayExpiresAt: tz("rotationReplayExpiresAt"),
    authTime: tz("authTime"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    unique("oauthRefreshToken_token_key").on(table.token),
    index("oauthRefreshToken_clientId_idx").on(table.clientId),
    index("oauthRefreshToken_sessionId_idx").on(table.sessionId),
    index("oauthRefreshToken_userId_idx").on(table.userId),
    index("oauthRefreshToken_authorizationCodeId_idx").on(table.authorizationCodeId),
  ],
);

export const oauthAccessToken = authSchema.table(
  "oauthAccessToken",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    token: text("token"),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, {
        name: "oauthAccessToken_clientId_oauthClient_clientId_fkey",
        onDelete: "cascade",
      }),
    sessionId: uuid("sessionId").references(() => session.id, {
      name: "oauthAccessToken_sessionId_session_id_fkey",
      onDelete: "set null",
    }),
    userId: uuid("userId").references(() => user.id, {
      name: "oauthAccessToken_userId_user_id_fkey",
      onDelete: "cascade",
    }),
    referenceId: text("referenceId"),
    authorizationCodeId: text("authorizationCodeId"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requestedUserInfoClaims").array(),
    refreshId: uuid("refreshId").references(() => oauthRefreshToken.id, {
      name: "oauthAccessToken_refreshId_oauthRefreshToken_id_fkey",
      onDelete: "cascade",
    }),
    expiresAt: tz("expiresAt"),
    createdAt: tz("createdAt"),
    revoked: tz("revoked"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    unique("oauthAccessToken_token_key").on(table.token),
    index("oauthAccessToken_clientId_idx").on(table.clientId),
    index("oauthAccessToken_sessionId_idx").on(table.sessionId),
    index("oauthAccessToken_userId_idx").on(table.userId),
    index("oauthAccessToken_authorizationCodeId_idx").on(table.authorizationCodeId),
    index("oauthAccessToken_refreshId_idx").on(table.refreshId),
  ],
);

export const oauthConsent = authSchema.table(
  "oauthConsent",
  {
    id: uuid("id")
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    clientId: text("clientId")
      .notNull()
      .references(() => oauthClient.clientId, {
        name: "oauthConsent_clientId_oauthClient_clientId_fkey",
        onDelete: "cascade",
      }),
    userId: uuid("userId").references(() => user.id, { name: "oauthConsent_userId_user_id_fkey", onDelete: "cascade" }),
    referenceId: text("referenceId"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requestedUserInfoClaims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: tz("createdAt"),
    updatedAt: tz("updatedAt"),
  },
  (table) => [index("oauthConsent_clientId_idx").on(table.clientId), index("oauthConsent_userId_idx").on(table.userId)],
);

export const oauthClientAssertion = authSchema.table("oauthClientAssertion", {
  id: uuid("id")
    .default(sql`pg_catalog.gen_random_uuid()`)
    .primaryKey(),
  expiresAt: tz("expiresAt").notNull(),
});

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
  {
    user,
    session,
    account,
    verification,
    jwks,
    oauthClient,
    oauthResource,
    oauthClientResource,
    oauthRefreshToken,
    oauthAccessToken,
    oauthConsent,
    oauthClientAssertion,
    twoFactor,
    passkey,
  },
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
      oauthClients: r.many.oauthClient({
        from: r.user.id,
        to: r.oauthClient.userId,
      }),
      oauthRefreshTokens: r.many.oauthRefreshToken({
        from: r.user.id,
        to: r.oauthRefreshToken.userId,
      }),
      oauthAccessTokens: r.many.oauthAccessToken({
        from: r.user.id,
        to: r.oauthAccessToken.userId,
      }),
      oauthConsents: r.many.oauthConsent({
        from: r.user.id,
        to: r.oauthConsent.userId,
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
      oauthRefreshTokens: r.many.oauthRefreshToken({
        from: r.session.id,
        to: r.oauthRefreshToken.sessionId,
      }),
      oauthAccessTokens: r.many.oauthAccessToken({
        from: r.session.id,
        to: r.oauthAccessToken.sessionId,
      }),
    },
    account: {
      user: r.one.user({
        from: r.account.userId,
        to: r.user.id,
      }),
    },
    oauthClient: {
      user: r.one.user({
        from: r.oauthClient.userId,
        to: r.user.id,
      }),
      oauthClientResources: r.many.oauthClientResource({
        from: r.oauthClient.clientId,
        to: r.oauthClientResource.clientId,
      }),
      oauthRefreshTokens: r.many.oauthRefreshToken({
        from: r.oauthClient.clientId,
        to: r.oauthRefreshToken.clientId,
      }),
      oauthAccessTokens: r.many.oauthAccessToken({
        from: r.oauthClient.clientId,
        to: r.oauthAccessToken.clientId,
      }),
      oauthConsents: r.many.oauthConsent({
        from: r.oauthClient.clientId,
        to: r.oauthConsent.clientId,
      }),
    },
    oauthResource: {
      oauthClientResources: r.many.oauthClientResource({
        from: r.oauthResource.identifier,
        to: r.oauthClientResource.resourceId,
      }),
    },
    oauthClientResource: {
      oauthClient: r.one.oauthClient({
        from: r.oauthClientResource.clientId,
        to: r.oauthClient.clientId,
      }),
      oauthResource: r.one.oauthResource({
        from: r.oauthClientResource.resourceId,
        to: r.oauthResource.identifier,
      }),
    },
    oauthRefreshToken: {
      oauthClient: r.one.oauthClient({
        from: r.oauthRefreshToken.clientId,
        to: r.oauthClient.clientId,
      }),
      session: r.one.session({
        from: r.oauthRefreshToken.sessionId,
        to: r.session.id,
      }),
      user: r.one.user({
        from: r.oauthRefreshToken.userId,
        to: r.user.id,
      }),
      oauthAccessTokens: r.many.oauthAccessToken({
        from: r.oauthRefreshToken.id,
        to: r.oauthAccessToken.refreshId,
      }),
    },
    oauthAccessToken: {
      oauthClient: r.one.oauthClient({
        from: r.oauthAccessToken.clientId,
        to: r.oauthClient.clientId,
      }),
      session: r.one.session({
        from: r.oauthAccessToken.sessionId,
        to: r.session.id,
      }),
      user: r.one.user({
        from: r.oauthAccessToken.userId,
        to: r.user.id,
      }),
      oauthRefreshToken: r.one.oauthRefreshToken({
        from: r.oauthAccessToken.refreshId,
        to: r.oauthRefreshToken.id,
      }),
    },
    oauthConsent: {
      oauthClient: r.one.oauthClient({
        from: r.oauthConsent.clientId,
        to: r.oauthClient.clientId,
      }),
      user: r.one.user({
        from: r.oauthConsent.userId,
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
