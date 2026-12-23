// The Better Auth configuration the `auth` CLI reads (`bun run auth:generate`, `bun run auth:check`): the server's own
// `createAuth`, so the CLI sees the same plugins, fields and ID setting the server runs with. The CLI only reads the
// options and the Drizzle schema: nothing here connects, signs or calls the PDS, so every runtime part is a stand-in.
import { Secret } from "@unset-sh/server-kit";
import { createLogger } from "../../shared/log/index.ts";
import type { Grant } from "../atproto/oauth/grant.ts";
import { createAuth } from "./better-auth.ts";
import { createAuthDatabase } from "./database.ts";

const log = createLogger({ service: "auth-cli", commit: "0".repeat(40), env: "dev", write: () => undefined });

export const auth = createAuth({
  database: createAuthDatabase({
    connection: {
      hostname: "127.0.0.1",
      port: 5432,
      database: "unset",
      username: "backend_auth",
      password: "",
      tls: false,
    },
    max: 1,
    connectTimeoutS: 1,
  }),
  secret: new Secret("cli-only-never-signs-anything-".repeat(2)),
  webOrigin: "http://127.0.0.1:5173",
  grant: {} as Grant,
  facts: { recordProfileOwner: () => Promise.resolve(), recordAccountOwner: () => Promise.resolve() },
  erase: () => Promise.resolve(),
  returned: () => Promise.resolve(),
  deleting: () => Promise.resolve(false),
  clientMetadataFetch: () => Promise.resolve(new Response(null, { status: 404 })),
  log,
});
