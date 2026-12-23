// The API's plugin events (plugin-events.ts) as a process of its own, for plugin-events.integration.test.ts: its queue,
// installations, permission decision and runner client are the real ones. The runner is the test's, so every process's
// runs meet there. A line on its stdin, `<member>/<time>`, raises that member's event, and it writes RAISED once that is
// in the queue or given up.
import type { Manifest } from "@unset-sh/plugin-contract";
import type { Connection } from "@unset-sh/server-kit";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { createPlugins } from "../modules/plugins/broker.ts";
import { memoryData } from "../modules/plugins/test-ports.ts";
import { createPluginRunner } from "../libs/plugin-sandbox/index.ts";
import { createPostgresAuthorizer } from "../libs/postgres/authorizer.ts";
import { createNotificationStore } from "../libs/postgres/notification-store.ts";
import { createPluginInstallations } from "../libs/postgres/plugin-installations.ts";
import { createPluginSwitch } from "../libs/postgres/plugin-switch.ts";
import { createPool } from "../libs/postgres/pool.ts";
import type { ValkeyOptions } from "../libs/valkey/client.ts";
import { createJobs } from "../libs/valkey/jobs.ts";
import { createLogger } from "../shared/log/index.ts";
import { wirePluginEvents } from "./plugin-events.ts";
import { pluginNotices } from "./plugin-notices.ts";
import { silent } from "../libs/postgres/test-log.ts";

export type PluginAppOptions = {
  readonly postgres: Connection;
  readonly valkey: ValkeyOptions;
  readonly prefix: string;
  /** Where the test's plugin runner listens. */
  readonly runner: string;
  /** The inbox of each member who has one here, by DID. */
  readonly users?: Readonly<Record<string, string>>;
  /** How long the queue keeps a job that was done. */
  readonly keepDoneMs?: number;
  /** Which image this copy runs: its packages are that image's own. */
  readonly image?: string;
  /** How long an event waits first for a copy that has its package. */
  readonly elsewhereMs?: number;
};

export const CHANGED = "sh.unset.plugin.event.profileChanged";
export const READ = "sh.unset.plugin.storage.read";
export const RAISED = "test.raised";
export const AUTHOR = "did:web:unset.sh";
export const NOTIFY = "sh.unset.plugin.notify";
/** The plugins Core offers here; each run is sent under its package's id. */
export const PLUGINS = ["notes", "feed"] as const;
/** The id of a plugin's package here, in an image. */
export const packageOf = (name: string, image = ""): string =>
  new Bun.CryptoHasher("sha256").update(`${name}${image}`).digest("hex");

if (import.meta.main) {
  const options = JSON.parse(process.env.APP ?? "") as PluginAppOptions;
  const write = (line: string) => process.stdout.write(line);
  const log = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write });
  const pool = createPool({
    connection: options.postgres,
    service: "plugin-app",
    max: 4,
    connectTimeoutS: 5,
    log: silent,
  });
  const jobs = createJobs({
    valkey: options.valkey,
    log,
    prefix: options.prefix,
    lockMs: 1_000,
    restoreEveryMs: 500,
    ...(options.keepDoneMs === undefined ? {} : { keepDoneMs: options.keepDoneMs }),
    ...(options.elsewhereMs === undefined ? {} : { elsewhereMs: options.elsewhereMs }),
  });
  const installations = createPluginInstallations(pool);
  const nothing = () => Promise.reject(new Error("not asked for here"));
  const plugins = createPlugins({
    catalog: {
      list: () =>
        Promise.resolve(
          PLUGINS.map((name) => ({
            package: packageOf(name, options.image),
            manifest: {
              name,
              author: AUTHOR,
              title: name,
              operations: [CHANGED, READ, NOTIFY],
              settings: [],
            } as unknown as Manifest,
            backend: "b",
            ui: "u",
          })),
        ),
    },
    packages: { file: () => Promise.resolve("module") },
    store: installations,
    switches: createPluginSwitch(pool, { approvalRequired: false }),
    runner: createPluginRunner({ url: options.runner, timeoutMs: 20_000 }),
    authorizer: createPostgresAuthorizer({ pool, log, timeoutMs: 2_000 }),
    core: {
      readProfile: nothing,
      notify: pluginNotices({
        memberUser: (did) => Promise.resolve(options.users?.[did] ?? null),
        store: createNotificationStore(pool),
        limit: () => Promise.resolve(true),
        choose: () => Promise.resolve({ show: true, badge: true }),
      }),
      saveBookmark: nothing,
      listBookmarks: nothing,
      removeBookmark: nothing,
      clearBookmarkPlaces: nothing,
    },
    blockedBy: () => Promise.resolve(false),
    mayOpen: () => Promise.resolve("allow"),
    data: memoryData(new Map()),
  });
  const events = wirePluginEvents({ log, installations, plugins }, jobs);
  // As main.ts stops.
  process.on("SIGTERM", () => {
    const stop = async () => {
      await jobs.stopWork();
      await events.raised();
      await jobs.stop();
      process.exit(0);
    };
    void stop();
  });
  // An event raised before the queue was first reached is dropped, as in an outage.
  while ((await jobs.exhausted()) === undefined) await Bun.sleep(20);
  for await (const line of console) {
    const [member = "", at = ""] = line.split("/");
    events.raise(parseDid(member) as Did, CHANGED, new Date(at));
    void events.raised().then(() => write(`${JSON.stringify({ event: RAISED })}\n`));
  }
}
