// Counts the cards that are both in a member's public repo and in their personal space, left by a change to fewer people
// that failed before those were recorded (docs/domains.md, "Counting duplicates"). It prints totals only.
//   bun src/count-duplicates.ts <did>
//   bun src/count-duplicates.ts --all
import { bootOrExit, exitOnConfigError } from "@unset-sh/server-kit";
import { backendConfig } from "./config.ts";
import { parseDid } from "./shared/identity/index.ts";
import { countDuplicates } from "./modules/page/duplicates.ts";
import { createCardRepo } from "./libs/atproto/pds/card-repo.ts";
import { createSpaceCardRepo } from "./libs/atproto/pds/space-repo.ts";
import { connectionOf } from "./libs/postgres/config.ts";
import { oauthSessionDids } from "./libs/postgres/oauth-stores.ts";
import { createPool } from "./libs/postgres/pool.ts";
import { createLogger } from "./shared/log/index.ts";
import { createAtprotoRuntime } from "./wiring/atproto-runtime.ts";

const [asked, ...rest] = process.argv.slice(2);
const one = asked === undefined || asked === "--all" ? null : parseDid(asked);
if (rest.length > 0 || (asked !== "--all" && one === null)) {
  process.stderr.write("usage: bun src/count-duplicates.ts <did> | --all\n");
  process.exit(2);
}

const config = bootOrExit(backendConfig);
const log = createLogger({ service: config.UNSET_SERVICE, commit: config.UNSET_COMMIT, env: config.UNSET_ENV });
const pool = (service: string) =>
  createPool({ connection: connectionOf(config), service, max: 2, connectTimeoutS: config.PG_CONNECT_TIMEOUT_S, log });
const [data, locks] = [pool("count-duplicates"), pool("count-duplicates-lock")];
try {
  const { pdsCall } = await createAtprotoRuntime(
    config,
    { pool: data, lockPool: locks, signInLockPool: locks },
    // No member asks for this count.
    () => Promise.resolve(null),
    log,
  ).catch(exitOnConfigError);
  const counted = await countDuplicates(
    { public: createCardRepo(pdsCall), private: createSpaceCardRepo(pdsCall) },
    one === null ? await oauthSessionDids(data) : [one],
  );
  process.stdout.write(`${JSON.stringify(counted)}\n`);
} finally {
  await Promise.allSettled([data.close(), locks.close()]);
}
