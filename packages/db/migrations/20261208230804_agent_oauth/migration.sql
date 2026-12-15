-- phase: expand
-- Agents (Alex, 2026-12-08): the tables @better-auth/mcp 1.7.25 keeps through @better-auth/oauth-provider 1.7.25, as
-- `bun run auth:generate` writes them, plus the jwt plugin's signing keys (private keys encrypted with Better Auth's
-- secret). Reached only by backend_auth. A member's consents and tokens go with them when the account is deleted.
CREATE TABLE "auth"."jwks" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"publicKey" text NOT NULL,
	"privateKey" text NOT NULL,
	"createdAt" timestamp with time zone NOT NULL,
	"expiresAt" timestamp with time zone,
	"alg" text,
	"crv" text
);
--> statement-breakpoint
CREATE TABLE "auth"."oauthAccessToken" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"token" text UNIQUE,
	"clientId" text NOT NULL,
	"sessionId" uuid,
	"userId" uuid,
	"referenceId" text,
	"authorizationCodeId" text,
	"resources" text[],
	"requestedUserInfoClaims" text[],
	"refreshId" uuid,
	"expiresAt" timestamp with time zone,
	"createdAt" timestamp with time zone,
	"revoked" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth"."oauthClient" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"clientId" text NOT NULL UNIQUE,
	"clientSecret" text,
	"clientDiscoveryId" text,
	"disabled" boolean DEFAULT false,
	"skipConsent" boolean,
	"enableEndSession" boolean,
	"subjectType" text,
	"scopes" text[],
	"clientCredentialsScopes" text[] DEFAULT '{}'::text[],
	"userId" uuid,
	"createdAt" timestamp with time zone,
	"updatedAt" timestamp with time zone,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"softwareId" text,
	"softwareVersion" text,
	"softwareStatement" text,
	"redirectUris" text[] NOT NULL,
	"postLogoutRedirectUris" text[],
	"backchannelLogoutUri" text,
	"backchannelLogoutSessionRequired" boolean,
	"tokenEndpointAuthMethod" text,
	"applicationType" text,
	"jwks" text,
	"jwksUri" text,
	"grantTypes" text[],
	"responseTypes" text[],
	"requirePKCE" boolean,
	"dpopBoundAccessTokens" boolean DEFAULT false,
	"referenceId" text,
	"metadata" jsonb
);
--> statement-breakpoint
CREATE TABLE "auth"."oauthClientAssertion" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"expiresAt" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth"."oauthClientResource" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"clientId" text NOT NULL,
	"resourceId" text NOT NULL,
	"metadata" jsonb,
	"createdAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "auth"."oauthConsent" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"clientId" text NOT NULL,
	"userId" uuid,
	"referenceId" text,
	"resources" text[],
	"requestedUserInfoClaims" text[],
	"scopes" text[] NOT NULL,
	"createdAt" timestamp with time zone,
	"updatedAt" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "auth"."oauthRefreshToken" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"token" text NOT NULL UNIQUE,
	"clientId" text NOT NULL,
	"sessionId" uuid,
	"userId" uuid NOT NULL,
	"referenceId" text,
	"authorizationCodeId" text,
	"resources" text[],
	"requestedUserInfoClaims" text[],
	"expiresAt" timestamp with time zone,
	"createdAt" timestamp with time zone,
	"revoked" timestamp with time zone,
	"rotatedAt" timestamp with time zone,
	"rotationReplayResponse" text,
	"rotationReplayExpiresAt" timestamp with time zone,
	"authTime" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth"."oauthResource" (
	"id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
	"identifier" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"accessTokenTtl" integer,
	"refreshTokenTtl" integer,
	"signingAlgorithm" text,
	"signingKeyId" text,
	"allowedScopes" text[],
	"customClaims" jsonb,
	"dpopBoundAccessTokensRequired" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"createdAt" timestamp with time zone,
	"updatedAt" timestamp with time zone,
	"policyVersion" integer DEFAULT 1,
	"metadata" jsonb
);
--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthAccessToken_clientId_idx" ON "auth"."oauthAccessToken" ("clientId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthAccessToken_sessionId_idx" ON "auth"."oauthAccessToken" ("sessionId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthAccessToken_userId_idx" ON "auth"."oauthAccessToken" ("userId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" ON "auth"."oauthAccessToken" ("authorizationCodeId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthAccessToken_refreshId_idx" ON "auth"."oauthAccessToken" ("refreshId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthClient_userId_idx" ON "auth"."oauthClient" ("userId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: unique
CREATE UNIQUE INDEX "oauthClientResource_clientId_resourceId_uidx" ON "auth"."oauthClientResource" ("clientId","resourceId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthClientResource_clientId_idx" ON "auth"."oauthClientResource" ("clientId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthClientResource_resourceId_idx" ON "auth"."oauthClientResource" ("resourceId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthConsent_clientId_idx" ON "auth"."oauthConsent" ("clientId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthConsent_userId_idx" ON "auth"."oauthConsent" ("userId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthRefreshToken_clientId_idx" ON "auth"."oauthRefreshToken" ("clientId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthRefreshToken_sessionId_idx" ON "auth"."oauthRefreshToken" ("sessionId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthRefreshToken_userId_idx" ON "auth"."oauthRefreshToken" ("userId");--> statement-breakpoint
-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" ON "auth"."oauthRefreshToken" ("authorizationCodeId");--> statement-breakpoint
ALTER TABLE "auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_clientId_oauthClient_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "auth"."oauthClient"("clientId") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_sessionId_session_id_fkey" FOREIGN KEY ("sessionId") REFERENCES "auth"."session"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthAccessToken" ADD CONSTRAINT "oauthAccessToken_refreshId_oauthRefreshToken_id_fkey" FOREIGN KEY ("refreshId") REFERENCES "auth"."oauthRefreshToken"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthClient" ADD CONSTRAINT "oauthClient_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthClientResource" ADD CONSTRAINT "oauthClientResource_clientId_oauthClient_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "auth"."oauthClient"("clientId") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthClientResource" ADD CONSTRAINT "oauthClientResource_resourceId_oauthResource_identifier_fkey" FOREIGN KEY ("resourceId") REFERENCES "auth"."oauthResource"("identifier") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthConsent" ADD CONSTRAINT "oauthConsent_clientId_oauthClient_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "auth"."oauthClient"("clientId") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthConsent" ADD CONSTRAINT "oauthConsent_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_clientId_oauthClient_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "auth"."oauthClient"("clientId") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "auth"."oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_sessionId_session_id_fkey" FOREIGN KEY ("sessionId") REFERENCES "auth"."session"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "auth"."oauthRefreshToken" ADD CONSTRAINT "oauthRefreshToken_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "auth"."user"("id") ON DELETE CASCADE;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON auth."jwks", auth."oauthClient", auth."oauthResource", auth."oauthClientResource",
  auth."oauthRefreshToken", auth."oauthAccessToken", auth."oauthConsent", auth."oauthClientAssertion" TO backend_auth;
