// One replica in a process of its own for work-lease.integration.test.ts, which imports `startReplica` and may stop or
// kill what it starts. Run as a program, this file is that process: it says on stdout when each piece of work began,
// wrote and ended, by the clock both processes share.
import { writeSync } from "node:fs";
import type { Connection } from "./config.ts";
import { LockNamespace, lockOn } from "./lock.ts";
import { createPool } from "./pool.ts";
import { LeaseError, withLease } from "./work-lease.ts";
import { silent } from "./test-log.ts";

type Plan = {
  readonly key: string;
  readonly workMs: number;
  readonly leaseMs: number;
  readonly waitMs: number;
  /** How many pieces of work, one after the other. */
  readonly turns?: number;
  /** A second lease to take while holding the first, once another process holds it. */
  readonly inner?: string;
  /** Holds the advisory lock with its connection in place of a lease. */
  readonly held?: true;
};

export type Said = {
  readonly what: "start" | "write" | "no write" | "end" | "inner" | LeaseError["code"];
  readonly at: number;
  readonly generation?: number;
};

export function startReplica(connection: Connection, plan: Plan) {
  const child = Bun.spawn([process.execPath, import.meta.path], {
    env: {},
    stdin: new Blob([JSON.stringify({ connection, plan })]),
    stdout: "pipe",
    stderr: "inherit",
  });
  const said: Said[] = [];
  const heard = (async () => {
    let rest = "";
    for await (const text of child.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + text).split("\n");
      rest = lines.pop() ?? "";
      said.push(...lines.map((line) => JSON.parse(line) as Said));
    }
  })();
  return {
    said,
    signal: (name: "SIGSTOP" | "SIGCONT" | "SIGKILL") => child.kill(name),
    /** Resolves once the process said `what`; the test's own timeout ends a wait that never does. */
    until: async (what: Said["what"]): Promise<Said> => {
      for (;;) {
        const found = said.find((line) => line.what === what);
        if (found !== undefined) return found;
        await Bun.sleep(5);
      }
    },
    done: async (): Promise<readonly Said[]> => {
      await child.exited;
      await heard;
      return said;
    },
  };
}

if (import.meta.main) {
  const { connection, plan } = (await Bun.stdin.json()) as { connection: Connection; plan: Plan };
  const pool = createPool({ connection, service: "test", max: 2, connectTimeoutS: 5, log: silent });
  const lock = { pool, log: { info() {}, warn() {}, error() {}, logError() {} } };
  const say = (what: Said["what"], more: Partial<Said> = {}) =>
    writeSync(1, `${JSON.stringify({ what, at: Date.now(), ...more })}\n`);
  const { key, workMs, inner, held, turns = 1, ...options } = plan;
  const refused = (error: unknown) => {
    if (!(error instanceof LeaseError)) throw error;
    say(error.code);
  };
  /** Returns when some process holds the lease `other`, or after five seconds: that one may have given up by then. */
  const heldByAnother = async (other: string) => {
    for (const end = Date.now() + 5_000; Date.now() < end; await Bun.sleep(5)) {
      const rows = await pool<
        unknown[]
      >`SELECT 1 FROM app.work_lease WHERE key = ${other} AND expires_at > clock_timestamp()`;
      if (rows.length > 0) return;
    }
  };
  await pool`SELECT 1`;
  if (held)
    await lockOn(lock, LockNamespace.pageAudience, { waitMs: options.waitMs })(key, async (stillHeld) => {
      say("start");
      await Bun.sleep(workMs);
      say((await stillHeld()) ? "write" : "no write");
      say("end");
    });
  for (let turn = 0; !held && turn < turns; turn++) {
    await withLease(
      lock,
      LockNamespace.pageAudience,
      key,
      async ({ stillHeld }) => {
        const at = Date.now();
        const [row] = await pool<{ generation: string }[]>`SELECT generation FROM app.work_lease WHERE key = ${key}`;
        say("start", { at, generation: Number(row?.generation) });
        await Bun.sleep(workMs);
        if (inner !== undefined) await heldByAnother(inner);
        if (inner === undefined) say((await stillHeld()) ? "write" : "no write");
        else
          await withLease(
            lock,
            LockNamespace.pageAudience,
            inner,
            () => Promise.resolve(void say("inner")),
            options,
          ).catch(refused);
        say("end");
      },
      options,
    ).catch(refused);
  }
  await pool.close();
}
