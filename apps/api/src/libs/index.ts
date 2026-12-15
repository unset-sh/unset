// The shared clients as one record of named Elysia plugins (src/libs/<system>/plugin.ts). main.ts builds it from the
// configuration; tests build it from fakes (src/libs/testing). A module `.use()`s the ones it reads; Elysia merges a
// decorator into every app that uses the plugin, so routes mounted beside that module see it too. A decorator therefore
// carries ready-made operations only, never a secret or an object that holds one.
import type { AuthDatabase } from "./auth/database.ts";
import { authDatabase } from "./auth/plugin.ts";
import type { Authz, AuthzSeed } from "./openfga/create.ts";
import { openfga } from "./openfga/plugin.ts";
import type { Database } from "./postgres/create.ts";
import { postgres } from "./postgres/plugin.ts";
import { valkey } from "./valkey/plugin.ts";
import type { Valkeys } from "./valkey/create.ts";

/** Every shared client, built once. */
export type Clients = {
  readonly db: Database;
  readonly authDatabase: AuthDatabase;
  readonly openfga: Authz;
  readonly openfgaSeed: AuthzSeed;
  readonly valkey: Valkeys;
};

/** One named plugin per client. */
export function libsOf(clients: Clients) {
  return {
    db: postgres(clients.db),
    authDatabase: authDatabase(clients.authDatabase),
    openfga: openfga(clients.openfga, clients.openfgaSeed),
    valkey: valkey(clients.valkey),
  };
}

export type Libs = ReturnType<typeof libsOf>;
