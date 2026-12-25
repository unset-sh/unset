// The API's graph job (graph-job.ts) as a process of its own, for graph-job.integration.test.ts: its queue, locks and
// Postgres are the real ones. The members' spaces, inboxes and lists are the test's (modules/graph/test-world.ts), asked
// over HTTP, so processes share them and the test can hold a call or take their hosts away.
import type { Connection } from "@unset-sh/server-kit";
import type { GraphPorts } from "../modules/graph/graph.ts";
import { createGraph } from "../modules/graph/test-world.ts";
import type { Did } from "../shared/identity/index.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createAccessEnded } from "../libs/postgres/access-ended.ts";
import { createGraphDue } from "../libs/postgres/graph-due.ts";
import { LockNamespace, lockOn } from "../libs/postgres/lock.ts";
import { createPool } from "../libs/postgres/pool.ts";
import type { ValkeyOptions } from "../libs/valkey/client.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { createLogger } from "../shared/log/index.ts";
import { wireGraphJob } from "./graph-job.ts";
import { shiftClock } from "./test-process.ts";
import { silent } from "../libs/postgres/test-log.ts";

export type GraphAppOptions = {
  readonly postgres: Connection;
  readonly valkey: ValkeyOptions;
  readonly prefix: string;
  /** Where the members' hosts are. */
  readonly hosts: string;
  /** Names the process's lock connections in Postgres. */
  readonly copy: string;
  /** Whether hosts tell of changes. */
  readonly notified: boolean;
  /** What one member asks of this process, as over HTTP, instead of it having the graph job. */
  readonly ask?: {
    readonly step: "ask" | "choose" | "answer";
    readonly me: Did;
    readonly other: Did;
  };
  /** How far this process's clock is wrong. */
  readonly clockMs?: number;
};

/** The ports of the world at `hosts`; a host that does not answer is unreachable, as the adapters say it. */
export function portsAt(hosts: string): Omit<GraphPorts, "ended"> {
  const call =
    (path: string) =>
    async (...args: unknown[]) => {
      try {
        const answer = await loopbackFetch(`${hosts}/${path}`, { method: "POST", body: JSON.stringify(args) });
        if (!answer.ok) throw new Error("away");
        return ((await answer.json()) as { value?: unknown }).value;
      } catch {
        return { ok: false, failure: "pds_unreachable", reason: "unavailable" };
      }
    };
  const group = (name: string, ...calls: string[]) =>
    Object.fromEntries(calls.map((each) => [each, call(`${name}.${each}`)]));
  return {
    own: group("own", "get", "list", "put", "remove", "refuseLate"),
    foreign: group("foreign", "put", "remove"),
    members: group("members", "ensure", "add", "remove", "list", "bar", "barred"),
    reader: group("reader", "discoverInbox", "read", "list", "writers"),
    published: group("published", "list", "put", "remove"),
    hasProfile: call("hasProfile"),
    knownHere: call("knownHere"),
    active: call("active"),
    tell: call("tell"),
    newKey: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
  } as unknown as Omit<GraphPorts, "ended">;
}

if (import.meta.main) {
  const options = JSON.parse(process.env.APP ?? "") as GraphAppOptions;
  if (options.clockMs !== undefined) shiftClock(options.clockMs);
  const log = createLogger({
    service: "backend",
    commit: "a".repeat(40),
    env: "test",
    write: (line) => process.stdout.write(line),
  });
  const pool = createPool({
    connection: options.postgres,
    service: options.copy,
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  const locks = createPool({
    connection: options.postgres,
    service: `${options.copy}-lock`,
    max: 2,
    connectTimeoutS: 5,
    log: silent,
  });
  const ports: GraphPorts = { ...portsAt(options.hosts), ended: createAccessEnded(pool) };
  if (options.ask !== undefined) {
    const { step, me, other } = options.ask;
    const graph = createGraph({
      ...ports,
      serialize: (did, work) => lockOn({ pool: locks, log }, LockNamespace.graph)(did, work),
    });
    if (step === "ask") await graph.ask(me, other, "follow");
    if (step === "choose") await graph.choose(me, other, true);
    if (step === "answer") await graph.answer(me, other, true);
    process.exit(0);
  }
  const jobs = createJobs({ valkey: options.valkey, log, prefix: options.prefix, lockMs: 1_000, restoreEveryMs: 500 });
  const { prompt } = wireGraphJob(
    {
      log,
      pool,
      graphDue: createGraphDue(pool),
      notified: options.notified,
      ports: () => ports,
      hold: lockOn({ pool: locks, log }, LockNamespace.graph),
      memberUser: () => Promise.resolve(null),
      pdsOf: () => Promise.resolve(new URL(options.hosts)),
      checkSpaces: () => Promise.resolve(true),
    },
    jobs,
  );
  process.on("SIGTERM", () => void jobs.stop().then(() => process.exit(0)));
  for await (const line of console) await prompt(line as Did);
}
