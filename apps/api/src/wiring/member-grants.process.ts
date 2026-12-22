// An API process that is renewing a member's credentials when it is told to stop, for member-grants.integration.test.ts:
// the grants and the server's shutdown that ship, on the Postgres login in GRANTS_POSTGRES. It prints "spent" once the
// refresh token is used up, and its authorization server answers only GRANTS_SLOW_MS later.
import { Elysia } from "elysia";
import type { Connection } from "@unset-sh/server-kit";
import { createPool } from "../libs/postgres/pool.ts";
import { serve } from "../server/http/serve.ts";
import { did, memberGrants, silent, standInServer } from "./member-grants.fixture.ts";

const connection = JSON.parse(process.env.GRANTS_POSTGRES ?? "") as Connection;
const pool = (service: string) => createPool({ connection, service, max: 2, connectTimeoutS: 2 });
const server = standInServer();
server.refreshed = async () => {
  process.stdout.write("spent\n");
  await Bun.sleep(Number(process.env.GRANTS_SLOW_MS));
};
const grants = await memberGrants({ pool: pool("grants"), lockPool: pool("grants-lock") }, server);
serve(new Elysia(), () => Promise.resolve(true), silent, { api: 0, probe: 0 }, undefined, grants.finishRenewals);
// Nobody waits for the answer, as when the request that asked has already been told to try again.
void grants.pdsCall(null, did, (xrpc) => xrpc.com.atproto.server.getSession(), { idempotent: true });
