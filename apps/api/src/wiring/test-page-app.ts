// The API's page job (page-job.ts) as a process of its own, for page-job.integration.test.ts to stop, kill and start
// beside another: its wiring, stores, queue and locks are the real ones. OpenFGA takes every level. The members' PDS is
// reached with the tokens in APP. A line on stdin prompts for the member it names, as a request does.
import type { Connection } from "@unset-sh/server-kit";
import type { Did } from "../shared/identity/index.ts";
import { callsTo, type PdsMember } from "../libs/atproto/test-pds.ts";
import { createNetGuard } from "../libs/egress/index.ts";
import { createAccountChecks } from "../libs/postgres/account-checks.ts";
import { createProfileLevels } from "../libs/postgres/authorizer.ts";
import { createPool } from "../libs/postgres/pool.ts";
import type { ValkeyOptions } from "../libs/valkey/client.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { createLogger } from "../shared/log/index.ts";
import { recordInBoth, repairLevel } from "./authz.ts";
import { wirePageJob } from "./page-job.ts";
import { shiftClock } from "./test-process.ts";

export type PageAppOptions = {
  readonly postgres: Connection;
  readonly valkey: ValkeyOptions;
  readonly prefix: string;
  readonly pds: string;
  readonly members: readonly PdsMember[];
  /** Names the process's lock connections in Postgres. */
  readonly copy: string;
  /** How far this process's clock is wrong. */
  readonly clockMs?: number;
};

if (import.meta.main) {
  const options = JSON.parse(process.env.APP ?? "") as PageAppOptions;
  if (options.clockMs !== undefined) shiftClock(options.clockMs);
  const log = createLogger({
    service: "backend",
    commit: "a".repeat(40),
    env: "test",
    write: (line) => process.stdout.write(line),
  });
  const pool = createPool({ connection: options.postgres, service: options.copy, max: 4, connectTimeoutS: 5 });
  const lockPool = createPool({
    connection: options.postgres,
    service: `${options.copy}-lock`,
    max: 2,
    connectTimeoutS: 5,
  });
  const levels = createProfileLevels(pool);
  const taken = {
    recordProfileOwner: () => Promise.resolve(),
    recordAccountOwner: () => Promise.resolve(),
    recordProfileVisibility: () => Promise.resolve(),
    forgetMember: () => Promise.resolve(),
  };
  const jobs = createJobs({
    valkey: options.valkey,
    log,
    prefix: options.prefix,
    lockMs: 1_000,
    restoreEveryMs: 500,
  });
  const none = () => Promise.resolve({ ok: false, reason: "not_found" } as const);
  const notFound = { read: none, readAvatar: none };
  const { prompt } = wirePageJob(
    {
      log,
      pool,
      lockPool,
      pageLockPool: lockPool,
      sessionStore: { get: () => Promise.resolve(undefined) },
      pdsCall: callsTo(options.pds, options.members, log),
      guard: createNetGuard({ internalHosts: [], allowLoopback: true, commit: "a".repeat(40) }),
      identity: { pdsOf: () => Promise.resolve(new URL(options.pds)) },
      queued: {
        facts: recordInBoth(levels, taken),
        repair: repairLevel(levels, taken, {
          may: () => Promise.resolve("allow"),
          ready: () => Promise.resolve(true),
        }),
      },
      accountChecks: createAccountChecks(pool),
      memberUser: () => Promise.resolve(null),
    },
    { libraryImages: notFound, privateImages: notFound },
    jobs,
  );
  process.on("SIGTERM", () => void jobs.stop().then(() => process.exit(0)));
  for await (const line of console) await prompt(line as Did);
}
