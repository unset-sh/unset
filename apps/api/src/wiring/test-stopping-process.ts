// An API process that is renewing a member's credentials when it is told to stop, for member-grants.integration.test.ts:
// the grants and the server's shutdown that ship, on the Postgres login in GRANTS_POSTGRES. It prints "spent" once the
// refresh token is used up. Its authorization server answers once a line came in, and GRANTS_SLOW_MS later at the
// soonest. It prints "refused" when the new credentials could not be stored.
import type { Connection } from "@unset-sh/server-kit";
import { createPool, type Pool } from "../libs/postgres/pool.ts";
import { createServer, serve } from "../serve.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";
import { did, standInServer } from "../libs/atproto/oauth/test-oauth-server.ts";
import { STOP_WITHIN_MS } from "../libs/atproto/oauth/renewals.ts";
import { memberGrants, silent } from "./test-member-grants.ts";

const connection = JSON.parse(process.env.GRANTS_POSTGRES ?? "") as Connection;
const pool = (service: string) => createPool({ connection, service, max: 2, connectTimeoutS: 2, log: silent });
const server = standInServer();
server.refreshed = async () => {
  process.stdout.write("spent\n");
  await Promise.all([Bun.sleep(Number(process.env.GRANTS_SLOW_MS)), Bun.stdin.stream().getReader().read()]);
};
const stores = pool("grants");
const telling = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => stores(strings, ...values), {
  // Every store sends Drizzle's compiled text through `unsafe` (packages/db `compile`).
  unsafe: (text: string, params: unknown[]) => {
    const sent = stores.unsafe(text, params);
    if (/^\s*update "app"\."oauth_session"/i.test(text)) sent.catch(() => process.stdout.write("refused\n"));
    return sent;
  },
  begin: stores.begin.bind(stores),
  options: stores.options,
}) as unknown as Pool;
const grants = await memberGrants({ pool: telling, lockPool: pool("grants-lock") }, server);
serve(
  createServer(testDeps(), silent),
  { ready: () => Promise.resolve(true), stop: () => {}, stopping: () => false },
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
