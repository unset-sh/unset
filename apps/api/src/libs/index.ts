// The shared clients, built once by main.ts from the configuration and handed to the features that use them; tests
// build them from fakes (src/libs/testing).
import type { Authorizer } from "../domains/authz/index.ts";
import type { AuthDatabase } from "./auth/database.ts";
import type { AuthzSeed } from "./openfga/create.ts";
import type { Database } from "./postgres/create.ts";
import type { Valkeys } from "./valkey/create.ts";

/** Every shared client, built once. */
export type Clients = {
  readonly db: Database;
  readonly authDatabase: AuthDatabase;
  /** Whoever decides permissions (AUTHZ_MODE). */
  readonly authorizer: Authorizer;
  readonly openfgaSeed: AuthzSeed;
  readonly valkey: Valkeys;
};
