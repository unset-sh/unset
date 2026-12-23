// An API process that is renewing a member's credentials when it is told to stop, for member-grants.integration.test.ts:
// the grants and the server's shutdown that ship, on the Postgres login in GRANTS_POSTGRES. It prints "spent" once the
// refresh token is used up, and its authorization server answers only GRANTS_SLOW_MS later.
import type { Connection } from "@unset-sh/server-kit";
import { createPool } from "../libs/postgres/pool.ts";
import { createServer, serve } from "../server/http/serve.ts";
import { testDeps } from "../server/http/test-deps/index.ts";
import { did, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import { STOP_WITHIN_MS } from "../libs/atproto/oauth/renewals.ts";
import { memberGrants, silent } from "./test-member-grants.ts";

const connection = JSON.parse(process.env.GRANTS_POSTGRES ?? "") as Connection;
const pool = (service: string) => createPool({ connection, service, max: 2, connectTimeoutS: 2 });
const server = standInServer();
server.refreshed = async () => {
  process.stdout.write("spent\n");
  await Bun.sleep(Number(process.env.GRANTS_SLOW_MS));
};
const grants = await memberGrants(
  { pool: pool("grants"), lockPool: pool("grants-lock"), signInLockPool: pool("grants-sign-in") },
  server,
);
serve(
  createServer(testDeps(), silent),
  () => Promise.resolve(true),
  silent,
  { api: 0, probe: 0 },
  undefined,
  grants.finishRenewals,
  undefined,
  STOP_WITHIN_MS,
);
const saved = await grants.sessionStore.get(did);
if (saved?.tokenSet.refresh_token === undefined) throw new Error("no credentials are stored");
server.adopt(saved.tokenSet.refresh_token, saved.dpopJwk);
// Nobody waits for the answer, as when the request that asked has already been told to try again.
void grants.pdsCall(null, did, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true });
