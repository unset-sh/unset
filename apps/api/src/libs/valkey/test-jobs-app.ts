// A small app with one background job, for jobs.integration.test.ts: started in the test, or as its own process that the
// test can kill (JOBS_APP holds the options). Its table is the source of truth, as a feature's own rows are:
// `work` holds each id's wanted version and the last one done, `run` one row per run.
import { SQL } from "bun";
import type { Connection } from "@unset-sh/server-kit";
import { createLogger } from "../../shared/log/index.ts";
import type { ValkeyOptions } from "./client.ts";
import { createJobs } from "./jobs.ts";

export const TABLES = `
  CREATE TABLE work (id text PRIMARY KEY, version int NOT NULL DEFAULT 1, done int NOT NULL DEFAULT 0, hold text);
  CREATE TABLE run (n serial, id text, copy text, version int, started timestamptz DEFAULT clock_timestamp(), ended timestamptz)`;

export type AppOptions = {
  readonly postgres: Connection;
  readonly valkey: ValkeyOptions;
  readonly prefix: string;
  /** Names this copy of the app in `run`. */
  readonly copy: string;
  readonly cron?: string;
  /** What the scheduled run is for: `PENDING` unless given. */
  readonly sweepId?: string;
  /** How far apart its scheduled runs are at the least. */
  readonly apartMs?: number;
  /** Further scheduled runs. */
  readonly others?: readonly { readonly id: string; readonly cron: string }[];
  readonly concurrency?: number;
  readonly lockMs?: number;
  readonly restoreEveryMs?: number;
  readonly attempts?: number;
  readonly reportMs?: number;
  readonly keepDoneMs?: number;
  readonly once?: boolean;
};

/** The id of the run that asks for one run per row still to do. */
export const PENDING = "pending";

export function startApp(options: AppOptions, write: (line: string) => void) {
  const { postgres, copy, cron = "0 * * * *", sweepId = PENDING, attempts, once = false, ...rest } = options;
  const sql = new SQL({ adapter: "postgres", ...postgres, max: 4 });
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write });
  const jobs = createJobs({ ...rest, log });

  const run = async (id: string, signal: AbortSignal) => {
    if (id === PENDING) {
      const rows = (await sql`SELECT id FROM work WHERE done < version`) as { id: string }[];
      await Promise.all(rows.map((row) => enqueue(row.id)));
      return;
    }
    const [work] = (await sql`SELECT version FROM work WHERE id = ${id}`) as { version: number }[];
    const [started] = (await sql`INSERT INTO run (id, copy, version) VALUES (${id}, ${copy}, ${work?.version ?? 0})
      RETURNING n`) as { n: number }[];
    // `open` runs hold until the signal; `stuck` ones ignore it; `fail` and `die` end at once.
    for (;;) {
      const [row] = (await sql`SELECT hold FROM work WHERE id = ${id}`) as { hold: string | null }[];
      if (row?.hold === "fail") throw new TypeError("secret row data", { cause: new Error("secret cause") });
      if (row?.hold === "die") process.kill(process.pid, "SIGKILL");
      if (row?.hold == null) break;
      if (row.hold !== "stuck") signal.throwIfAborted();
      await Bun.sleep(20);
    }
    await sql`UPDATE run SET ended = clock_timestamp() WHERE n = ${started?.n ?? 0}`;
    await sql`UPDATE work SET done = ${work?.version ?? 0} WHERE id = ${id}`;
  };
  const { enqueue } = jobs.start({
    name: "work",
    run,
    once,
    // A delivery that is asked for once has no row a sweep could find.
    sweeps: once
      ? []
      : [
          { id: sweepId, cron, ...(options.apartMs === undefined ? {} : { apartMs: options.apartMs }) },
          ...(options.others ?? []),
        ],
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    timeoutMs: 60_000,
    ...(attempts === undefined ? {} : { attempts }),
  });
  const stop = async () => {
    await jobs.stop();
    // At once: a run that ignored its signal may still be asking.
    await sql.close({ timeout: 0 });
  };
  return { ...jobs, enqueue, stop };
}

if (import.meta.main) {
  const app = startApp(JSON.parse(process.env.JOBS_APP ?? "") as AppOptions, (line) => process.stdout.write(line));
  process.on("SIGTERM", () => void app.stop().then(() => process.exit(0)));
}
