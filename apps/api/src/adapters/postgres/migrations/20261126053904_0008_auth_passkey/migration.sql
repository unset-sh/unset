-- phase: expand
-- Passkeys and security keys (Alex, 2026-11-26): the table @better-auth/passkey 1.7.25 keeps (its `schema`, as
-- `bun run auth:generate` writes it into src/adapters/auth/schema.ts), reached only by `backend_auth`, plus the
-- constraints below, which the plugin does not add. A passkey is the member's: it goes when the member does.
CREATE TABLE auth."passkey" (
  "id" uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
  "name" text,
  "publicKey" text NOT NULL,
  "userId" uuid NOT NULL REFERENCES auth."user" ("id") ON DELETE CASCADE,
  -- One row per credential: the plugin finds a passkey by this id alone when it checks a signature
  -- (@better-auth/passkey dist/index.mjs `verifyPasskeyAuthentication`), so a second row with the same id, which a
  -- crafted registration could make, must be refused rather than shadow the first.
  "credentialID" text NOT NULL UNIQUE,
  "counter" integer NOT NULL CHECK ("counter" >= 0),
  -- @simplewebauthn/server 13 `CredentialDeviceType`.
  "deviceType" text NOT NULL CHECK ("deviceType" IN ('singleDevice', 'multiDevice')),
  "backedUp" boolean NOT NULL,
  "transports" text,
  "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP,
  "aaguid" text
);

-- query: src/adapters/auth/better-auth.ts
-- why: foreign-key
CREATE INDEX "passkey_userId_idx" ON auth."passkey" ("userId");

GRANT SELECT, INSERT, UPDATE, DELETE ON auth."passkey" TO backend_auth;
