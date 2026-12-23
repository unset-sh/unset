// The staging reset's two commands (deploy/environments/staging/reset): what they refuse, that looking is the default,
// the order in which they change things, and that a stop at any of these leaves something to run again. Docker is a stub
// on PATH that writes down what it was asked; the parts themselves are tested where their database and PDS are
// (packages/db/src/staging-reset.integration.test.ts, apps/api/src/libs/atproto/staging-reset-spaces.check.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refusal } from "../deploy/environments/staging/reset/fresh-backup.ts";

const staging = join(import.meta.dir, "..", "deploy", "environments", "staging");
const SNAPSHOT = "0123abcd";
const FULL = SNAPSHOT.repeat(8);
const GONE = "did:plc:cccccccccccccccccccccccc";
const LATE = "did:plc:dddddddddddddddddddddddd";
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

type Stack = {
  readonly running: readonly string[];
  readonly stopped: readonly string[];
  readonly closed: string;
  readonly policy: string;
  readonly server: string;
  readonly owner: string;
  readonly backup: { readonly id: string; readonly hostname: string; readonly time: string };
  readonly files: readonly string[];
  readonly members: number;
  readonly deleted: string;
  readonly left: number;
  /** The step at which everything stops. */
  readonly stopAt?: string;
  /** A service that starts once this step is done. */
  readonly startsAfter?: string;
  /** A step in which a service started and stopped again. */
  readonly passesBy?: string;
  /** Somebody whose deletion a writer records just before the logins are shut. */
  readonly late?: string;
  /** Sessions in `unset` that do not end when they are put out. */
  readonly staying?: number;
  /** Dropped, and not made anew yet. */
  readonly noDatabase?: boolean;
};
const DATABASES = ["postgres", "synapse-db", "plc-db", "ozone-db"];
const VOLUMES = [
  "pds",
  "group-host",
  "rustfs",
  ...["maya", "kenji", "amara", "jordan"].map((who) => `personas-${who}`),
];
const closedSite = (): Stack => ({
  running: [...DATABASES, "rustfs"],
  stopped: ["web", "api", "indexer", "pds", "tap", "synapse", "chat-door", "traefik"],
  closed: minutesAgo(60),
  policy: "unless-stopped",
  server: "777",
  owner: "0 600",
  backup: { id: FULL, hostname: "practice", time: minutesAgo(30) },
  files: [
    ...["unset", "openfga", "synapse", "plc", "ozone"].map((name) => `/data/dumps/${name}.dump`),
    ...VOLUMES.map((name) => `/data/${name}`),
  ],
  members: 2,
  deleted: GONE,
  left: 0,
});
/** Before going back the file store is stopped too. */
const databasesOnly = (): Stack => ({
  ...closedSite(),
  running: DATABASES,
  stopped: [...closedSite().stopped, "rustfs"],
});

/** `docker ps`, asked before every step, in plain shell: it is most of what the commands ask. */
const DOCKER = `#!/bin/sh
[ "$1" = ps ] || exec bun "\${0%docker}docker.ts" "$@"
{ read -r running; read -r stopped; read -r after; } < "$STUB_PS"
[ -z "$after" ] || while read -r did; do [ "$did" != "$after" ] || running="$running pds"; done < "$STUB_DONE"
shown=$running
case " $* " in *status=exited*) shown=$stopped ;; *" -a"*) shown="$running $stopped" ;; esac
case "$*" in *project=practice*) ;; *) exit 0 ;; esac
for one in $shown; do
  case "$one" in postgres) volume=postgres ;; *-db) volume=\${one%-db} ;; rustfs) volume=rustfs ;; *) volume=none ;; esac
  case " $* " in *service=*) case " $* " in *"service=$one "*) ;; *) continue ;; esac ;; esac
  case " $* " in *volume=*) case " $* " in *"volume=practice_$volume-data "*) ;; *) continue ;; esac ;; esac
  echo "$one"
done
`;
const REST = `
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const stack = JSON.parse(readFileSync(process.env.STUB_STACK, "utf8"));
const did = (what) => {
  if (what === stack.stopAt) process.exit(137);
  appendFileSync(process.env.STUB_DONE, what + "\\n");
};
const line = args.join(" ");
// The store's keys, which every restic call gets as a file: where it is, and who may read it.
const keys = /--env-file (\\S+)/.exec(line)?.[1];
if (keys) writeFileSync(process.env.STUB_DONE + ".keys", keys + " " + (statSync(keys).mode & 0o777).toString(8));
if (line.includes("StartedAt")) {
  const seen = stack.passesBy && readFileSync(process.env.STUB_DONE, "utf8").split("\\n").includes(stack.passesBy);
  console.log("2026-12-01T00:00:00.5Z\\n" + (seen ? new Date(Date.now() + 5000).toISOString() : "2026-12-01T00:00:00.5Z"));
} else if (args[0] === "inspect") {
  console.log(line.includes("FinishedAt") ? stack.closed : line.includes("RestartPolicy") ? stack.policy : "pds-image");
} else if (args[0] === "volume") process.exit(0);
else if (line.includes("snapshots --json")) console.log(JSON.stringify([stack.backup]));
else if (line.includes("restic") && line.includes(" ls ")) console.log(stack.files.join("\\n"));
else if (line.includes("fresh-backup.ts")) {
  const script = /-v (\\S+?fresh-backup.ts):/.exec(line)[1];
  const { exitCode } = Bun.spawnSync(["bun", script, ...args.slice(args.indexOf("/fresh-backup.ts") + 1)], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(exitCode);
} else if (/ dump \\S+ \\/data/.test(line)) console.log("CREATE ROLE backend;\\nALTER ROLE backend PASSWORD 'SCRAM-SHA-256$hash';");
else if (line.includes("pg_restore")) did("load " + args[2]);
else if (line.includes(" restore ")) did("volume " + args.at(-5).split("/").at(-1));
else if (line.includes("_valkey-queue-data:")) did("empty the queue");
else if (line.includes("reset-spaces.ts")) did(args.includes("--run") ? "spaces" : "count spaces");
else if (args[0] === "exec" && args.includes("rustfs")) did(args.includes("--run") ? "plugin-data" : "count plugin-data");
else if (line.includes("_tap-data:")) did("empty tap");
else if (line.includes("end=COMMIT")) did("database");
else if (line.includes("end=ROLLBACK")) {
  did("count database");
  console.log("members " + stack.members);
} else if (line.includes("system_identifier")) console.log(stack.server);
else if (line.includes("ALTER DATABASE unset CONNECTION LIMIT 0")) did("shut");
else if (line.includes("ALTER DATABASE unset CONNECTION LIMIT -1")) did("open");
else if (line.includes("pg_terminate_backend")) did("put out");
else if (line.includes("FROM pg_stat_activity")) console.log(stack.staying ?? 0);
else if (line.includes("FROM pg_database")) console.log(stack.noDatabase ? "" : 1);
else if (line.includes("psql")) {
  const asked = line.includes("FROM app.erased_member");
  const text = asked ? "" : readFileSync(0, "utf8");
  if (asked || text.includes("to_regclass")) {
    did("ask who is deleted");
    const shut = readFileSync(process.env.STUB_DONE, "utf8").split("\\n").includes("shut");
    console.log([stack.deleted, ...(stack.late && shut ? [stack.late] : [])].filter(Boolean).join("\\n"));
  }
  const gone = /COPY gone FROM STDIN;\\n([^]*?)\\n\\\\\\./.exec(text)?.[1];
  if (gone !== undefined && text.includes("INSERT INTO app.erasure_pending")) did("delete again " + gone);
  else if (gone !== undefined) console.log(stack.left);
}
`;

// A case runs the whole command up to four times, each with dozens of processes.
setDefaultTimeout(30_000);
let work: string;
let state: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "stub-docker-"));
  state = join(work, "state");
  for (const [name, text] of [
    ["docker", DOCKER],
    ["docker.ts", REST],
    ["flock", "#!/bin/sh\n"],
    ["stat", '#!/bin/sh\necho "$STUB_OWNER"\n'],
  ] as const) {
    writeFileSync(join(work, name), text);
    chmodSync(join(work, name), 0o755);
  }
  writeFileSync(join(work, "key"), "key\n");
  // The backup's own file, with empty lists written so that the Mac's bash 3.2 reads them too.
  const common = readFileSync(join(staging, "backup", "common.sh"), "utf8");
  writeFileSync(join(work, "common.sh"), common.replace(/"\$\{(network|options)\[@\]\}"/g, '${$1[@]+"${$1[@]}"}'));
  // The commands themselves, with this folder's files in the place of the machine's: no setting can name others.
  cpSync(join(staging, "reset"), join(work, "reset"), { recursive: true });
  const shared = join(work, "reset", "common.sh");
  writeFileSync(
    shared,
    readFileSync(shared, "utf8")
      .replace("/etc/unset-backup/this-stack", join(work, "this-stack"))
      .replace("/etc/machine-id", join(work, "machine-id")),
  );
  writeFileSync(join(work, "machine-id"), "machine-1\n");
  const settings = {
    COMPOSE_PROJECT: "practice",
    BACKUP_TARGETS: join(staging, "backup", "targets"),
    BACKUP_DIR: join(state, "work"),
    RESTIC_PASSWORD_FILE: join(work, "key"),
    BACKUP_S3_ENDPOINT: "http://store.invalid",
    BACKUP_S3_BUCKET: "backup",
    BACKUP_S3_ACCESS_KEY_FILE: join(work, "key"),
    BACKUP_S3_SECRET_KEY_FILE: join(work, "key"),
  };
  writeFileSync(
    join(work, "env"),
    Object.entries(settings)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(""),
  );
});
afterAll(() => rmSync(work, { recursive: true, force: true }));
const DRILLED = ["unset", "synapse", "plc", "ozone", "openfga", ...VOLUMES];
beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  writeFileSync(join(state, "drills"), `${FULL} 2026-12-24T10:00:00Z ${DRILLED.join(" ")}\n`);
  writeFileSync(join(work, "this-stack"), "practice machine-1 777\n");
});

const command =
  (script: "reset" | "restore") =>
  async (args: readonly string[], stack: Stack, env = {}) => {
    const [file, done] = [join(work, "stack.json"), join(work, "done")];
    writeFileSync(file, JSON.stringify(stack));
    writeFileSync(done, "");
    const seen = join(work, "ps");
    writeFileSync(seen, `${stack.running.join(" ")}\n${stack.stopped.join(" ")}\n${stack.startsAfter ?? ""}\n`);
    const child = Bun.spawn(["bash", join(work, "reset", `${script}.sh`), ...args], {
      env: {
        PATH: `${work}:${process.env.PATH ?? ""}`,
        BACKUP_SCRIPTS: work,
        BACKUP_ENV: join(work, "env"),
        STUB_STACK: file,
        STUB_DONE: done,
        STUB_PS: seen,
        STUB_OWNER: stack.owner,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, error, out] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
      new Response(child.stdout).text(),
    ]);
    return { code, error, out, did: readFileSync(done, "utf8").split("\n").filter(Boolean) };
  };
const reset = command("reset");
const restore = command("restore");
const NAMED = ["--target", "practice", "--backup", SNAPSHOT];
const COUNTS = ["count database", "count spaces", "count plugin-data"];
/** `--run` with the number a dry run of the closed site prints, as somebody who read it types it. */
let printed: string | undefined;
async function doIt() {
  printed ??= /--counted (\d+)$/m.exec((await reset(NAMED, closedSite())).out)?.[1];
  if (printed === undefined) throw new Error("the dry run printed no number");
  return [...NAMED, "--run", "--counted", printed];
}

describe("the reset", () => {
  test("only counts, unless it is told to run", async () => {
    expect(await reset(["--target", "practice"], closedSite())).toMatchObject({ code: 0, did: COUNTS });
    expect(await reset(NAMED, closedSite())).toMatchObject({ code: 0, did: COUNTS });
  });

  test("counts while the site is open, without a number to run with", async () => {
    const open = { ...closedSite(), running: [...closedSite().running, "api", "pds"], stopped: [] };
    const { code, out, did } = await reset(["--target", "practice"], open);
    expect({ code, did }).toEqual({ code: 0, did: ["count database", "count plugin-data"] });
    expect(out).not.toContain("--counted");
  });

  const PARTS = ["shut", "put out", "spaces", "plugin-data", "empty tap", "database"];
  test("counts, keeps every writer out, and does the database last, which says who the members are", async () => {
    expect(await reset(await doIt(), closedSite())).toMatchObject({ code: 0, did: [...COUNTS, ...PARTS, "open"] });
  });

  test.each(["shut", "spaces", "plugin-data", "database"])(
    "stopped at %s it stays closed, and the same again does all of it",
    async (stopAt) => {
      const args = await doIt();
      const stopped = await reset(args, { ...closedSite(), stopAt });
      expect(stopped.code).not.toBe(0);
      expect(stopped.did).not.toContain("open");
      expect(await reset(args, closedSite())).toMatchObject({ code: 0, did: [...COUNTS, ...PARTS, "open"] });
    },
  );

  test("deletes no further once something started meanwhile, and lets nobody in", async () => {
    const { code, did, error } = await reset(await doIt(), { ...closedSite(), startsAfter: "spaces" });
    expect({ code, last: did.at(-1) }).toEqual({ code: 1, last: "spaces" });
    expect(error).toContain("more runs than may");
  });

  test("sees also what started and stopped again meanwhile", async () => {
    const { code, did, error } = await reset(await doIt(), { ...closedSite(), passesBy: "spaces" });
    expect({ code, last: did.at(-1) }).toEqual({ code: 1, last: "spaces" });
    expect(error).toContain("started meanwhile");
    expect((await restore([...NAMED, "--keep"], closedSite())).error).toContain("has not ended");
    // What it stopped for is after the backup by now, and the backup still is the one that leads back.
    expect(await reset(await doIt(), { ...closedSite(), closed: minutesAgo(1) })).toMatchObject({ code: 0 });
  });

  test("goes on only with the backup it began with", async () => {
    const other = { ...closedSite(), backup: { ...closedSite().backup, id: "f".repeat(64) } };
    writeFileSync(
      join(state, "drills"),
      [FULL, other.backup.id].map((id) => `${id} now ${DRILLED.join(" ")}\n`).join(""),
    );
    await reset(await doIt(), { ...closedSite(), stopAt: "spaces" });
    expect(readFileSync(join(state, "move", "backup"), "utf8")).toBe(`${FULL}\n`);
    const { code, error, did } = await reset(["--target", "practice", "--backup", "ffffffff"], other);
    expect({ code, did }).toEqual({ code: 1, did: [] });
    expect(error).toContain(`began with the backup ${FULL}`);
  });

  test("does not run a second time once it has ended", async () => {
    const args = await doIt();
    await reset(args, closedSite());
    expect(await reset(args, closedSite())).toMatchObject({ code: 1, did: [] });
  });

  test.each<[string, string[]]>([
    ["no stack", ["--backup", SNAPSHOT, "--run", "--counted", "1"]],
    ["no backup", ["--target", "practice", "--run", "--counted", "1"]],
    ["whatever backup came last", ["--target", "practice", "--backup", "latest", "--run", "--counted", "1"]],
    ["no number of a dry run", [...NAMED, "--run"]],
    ["an unknown word", ["--target", "practice", "--force"]],
  ])("refuses %s", async (_, args) => {
    expect(await reset(args, closedSite())).toMatchObject({ code: 2, did: [] });
  });

  test("changes nothing when the counts are not those somebody read", async () => {
    const { code, error, did } = await reset(await doIt(), { ...closedSite(), members: 3 });
    expect({ code, did }).toEqual({ code: 1, did: COUNTS });
    expect(error).toContain("count again");
  });

  test.each<[string, Partial<Stack>, string]>([
    ["the site still runs", { running: [...closedSite().running, "api"] }, "more runs than may"],
    ["chat still runs", { running: [...closedSite().running, "synapse"] }, "more runs than may"],
    ["something nobody thought of runs", { running: [...closedSite().running, "new-thing"] }, "more runs than may"],
    ["the backup is another stack's", { backup: { ...closedSite().backup, hostname: "other" } }, "not a backup of"],
    ["the backup is from before", { backup: { ...closedSite().backup, time: minutesAgo(90) } }, "before the site was"],
    ["the backup is without the old permissions", { files: ["/data/dumps/unset.dump", "/data/pds"] }, "openfga.dump"],
    ["the stopped PDS is gone", { stopped: ["api"] }, "expected one container of pds"],
    ["the stopped API is gone", { stopped: ["pds"] }, "container of api is gone"],
    ["nothing says when the site closed", { closed: "" }, "cannot be told when"],
    ["another backup passed the drill", { backup: { ...closedSite().backup, id: "f".repeat(64) } }, "restore drill"],
  ])("deletes nothing when %s", async (_, change, says) => {
    const args = await doIt();
    const { code, error, did } = await reset(args, { ...closedSite(), ...change });
    expect({ code, did }).toEqual({ code: 1, did: [] });
    expect(error).toContain(says);
  });

  test("deletes nothing when the drill did not read back every store", async () => {
    const args = await doIt();
    writeFileSync(
      join(state, "drills"),
      `${FULL} 2026-12-24T10:00:00Z ${DRILLED.filter((one) => one !== "synapse").join(" ")}\n`,
    );
    const { code, error, did } = await reset(args, closedSite());
    expect({ code, did }).toEqual({ code: 1, did: [] });
    expect(error).toContain("did not read back synapse");
  });

  test("does not begin when Docker may start a stopped service by itself", async () => {
    const { code, did } = await reset(await doIt(), { ...closedSite(), policy: "always" });
    expect({ code, did }).toEqual({ code: 1, did: COUNTS });
  });

  test("does not begin while going back is not finished", async () => {
    const args = await doIt();
    mkdirSync(join(state, "move", "going-back"), { recursive: true });
    expect(await reset(args, closedSite())).toMatchObject({ code: 1, did: [] });
  });
});

describe.each([
  ["the reset", reset, ["--target", "practice"], closedSite],
  ["going back", restore, NAMED, databasesOnly],
] as const)("%s runs on the marked machine only", (_, run, args, stack) => {
  test.each<[string, string | null, Partial<Stack>, string]>([
    ["is not marked", null, {}, "not marked"],
    ["is marked for another stack", "elsewhere machine-1 777\n", {}, "another stack"],
    ["has a copy of another machine's mark", "practice machine-2 777\n", {}, "another machine"],
    ["runs another Postgres server", "practice machine-1 777\n", { server: "778" }, "another Postgres server"],
    ["has a mark without a server", "practice machine-1\n", {}, "another Postgres server"],
    ["has a mark anybody could write", "practice machine-1 777\n", { owner: "501 644" }, "must be root's"],
  ])("not where it %s", async (_case, mark, change, says) => {
    if (mark === null) rmSync(join(work, "this-stack"));
    else writeFileSync(join(work, "this-stack"), mark);
    const { code, error, did } = await run(args, { ...stack(), ...change });
    expect({ code, did }).toEqual({ code: 1, did: [] });
    expect(error).toContain(says);
  });

  test("not on a stack that the backup's settings are not for, whatever the caller sets", async () => {
    const other = args.map((one) => (one === "practice" ? "elsewhere" : one));
    const { code, error, did } = await run(other, stack(), { COMPOSE_PROJECT: "elsewhere" });
    expect({ code, did }).toEqual({ code: 1, did: [] });
    expect(error).toContain("not elsewhere");
  });

  test("not when the backup's settings leave the stack out and only the caller names it", async () => {
    const unnamed = join(work, "env-unnamed");
    writeFileSync(unnamed, readFileSync(join(work, "env"), "utf8").replace("COMPOSE_PROJECT=practice\n", ""));
    const { code, did } = await run(args, stack(), { BACKUP_ENV: unnamed, COMPOSE_PROJECT: "practice" });
    expect({ code, did }).toEqual({ code: 1, did: [] });
  });
});

test("a backup older than six hours is refused, however long the site has been closed", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const at = (time: string) => refusal([{ hostname: "practice", time }], "practice", ["2026-12-24T01:00:00Z"], now);
  expect(at("2026-12-24T07:00:00.5+01:00")).toBeNull();
  expect(at("2026-12-24T05:59:00Z")).toContain("six hours");
  expect(refusal([], "practice", ["2026-12-24T01:00:00Z"], now)).toContain("no single backup");
});

describe("going back", () => {
  const RUN = [...NAMED, "--run"];
  const list = () => join(state, "move", "going-back", "deleted");
  const mark = (name: string, text: string) => writeFileSync(join(state, "move", name), text);
  beforeEach(() => {
    mkdirSync(join(state, "move"));
    mark("backup", `${FULL}\n`);
    mark("reset-done", "2026-12-24T11:00:00Z\n");
  });

  test("changes nothing unless it is told to run", async () => {
    expect(await restore(NAMED, databasesOnly())).toMatchObject({ code: 0, did: [] });
    expect(existsSync(list())).toBe(false);
  });

  const STEPS = [
    "shut",
    "put out",
    "ask who is deleted",
    "load postgres",
    `delete again ${GONE}`,
    "load synapse-db",
    "load plc-db",
    "load ozone-db",
    ...VOLUMES.map((name) => `volume ${name}`),
    "empty the queue",
    "empty tap",
    "open",
  ];
  test("loads all of the backup, queues the deletions made since, and only then lets the old release in", async () => {
    const { code, did } = await restore(RUN, databasesOnly());
    expect(code).toBe(0);
    // `unset` is shut again as soon as it is made anew.
    expect(did).toEqual(STEPS.flatMap((one) => (one === "load postgres" ? [one, "shut"] : [one])));
  });

  test("knows also who was deleted right before the logins were shut", async () => {
    expect((await restore(RUN, { ...databasesOnly(), late: LATE })).did).toContain(LATE);
    expect(readFileSync(list(), "utf8")).toBe(`${GONE}\n${LATE}\n`);
  });

  test("adds who was deleted since a stop to those it knew", async () => {
    const stopped = await restore(RUN, { ...databasesOnly(), startsAfter: "ask who is deleted" });
    expect({ code: stopped.code, last: stopped.did.at(-1) }).toEqual({ code: 1, last: "ask who is deleted" });
    expect(await restore(RUN, { ...databasesOnly(), deleted: LATE })).toMatchObject({ code: 0 });
    expect(readFileSync(list(), "utf8")).toBe(`${GONE}\n${LATE}\n`);
  });

  test("goes on with those it knew when the database is gone, and not without them", async () => {
    const between = { ...databasesOnly(), noDatabase: true };
    expect(await restore(RUN, between)).toMatchObject({ code: 1, did: [] });
    await restore(RUN, { ...databasesOnly(), stopAt: "load postgres" });
    const { code, did } = await restore(RUN, between);
    expect({ code, asked: did.includes("ask who is deleted") }).toEqual({ code: 0, asked: false });
    expect(did).toContain(`delete again ${GONE}`);
  });

  test("goes no further while somebody is still in the database", async () => {
    const { code, did } = await restore(RUN, { ...databasesOnly(), staying: 1 });
    expect({ code, did }).toEqual({ code: 1, did: ["shut", "put out"] });
  });

  test.each([
    "ask who is deleted",
    "load postgres",
    `delete again ${GONE}`,
    "load synapse-db",
    "volume pds",
    "empty tap",
  ])("stopped at %s it stays closed, and the same again knows who was deleted", async (stopAt) => {
    const stopped = await restore(RUN, { ...databasesOnly(), stopAt });
    expect(stopped.code).not.toBe(0);
    expect(stopped.did).not.toContain("open");
    expect(await restore([...NAMED, "--finish"], databasesOnly())).toMatchObject({ code: 1 });
    // The half restored database would name nobody.
    const again = await restore(RUN, { ...databasesOnly(), deleted: stopAt === "ask who is deleted" ? GONE : "" });
    expect(again.code).toBe(0);
    expect(again.did).toContain(`delete again ${GONE}`);
    expect(again.did.at(-1)).toBe("open");
  });

  test("keeps no password on disk, and who was deleted for root's eyes only, until all are deleted again", async () => {
    await restore(RUN, { ...databasesOnly(), stopAt: "load synapse-db" });
    const { stdout } = Bun.spawnSync(["grep", "-rl", "SCRAM-SHA-256", state]);
    expect(stdout.toString()).toBe("");
    expect(statSync(list()).mode & 0o777).toBe(0o600);
    expect(statSync(join(state, "move", "going-back")).mode & 0o777).toBe(0o700);
    await restore(RUN, databasesOnly());
    const site = { ...databasesOnly(), running: [...DATABASES, "api"] };
    const waiting = await restore([...NAMED, "--finish"], { ...site, left: 1 });
    expect(waiting.code).toBe(1);
    expect(waiting.error).toContain("1 deletions are not repeated yet");
    expect(existsSync(list())).toBe(true);
    expect((await restore([...NAMED, "--finish"], site)).out).toContain("The site may open");
    expect(readdirSync(state).filter((name) => name.startsWith("move"))).toEqual([]);
  });

  test.each(["look", "--run", "--finish", "--keep"])(
    "knows only the backup the reset was allowed with: %s",
    async (step) => {
      const named = ["--target", "practice", "--backup", "ffffffff", ...(step === "look" ? [] : [step])];
      const other = { ...databasesOnly(), backup: { ...closedSite().backup, id: "f".repeat(64) } };
      const refused = await restore(named, other);
      expect(refused).toMatchObject({ code: 1, did: [] });
      expect(refused.error).toContain(`allowed with the backup ${FULL}`);
      rmSync(join(state, "move"), { recursive: true });
      expect((await restore(named, other)).error).toContain("no reset began here");
    },
  );

  test("keeps nothing while the reset has not ended", async () => {
    rmSync(join(state, "move", "reset-done"));
    const { code, error } = await restore([...NAMED, "--keep"], closedSite());
    expect({ code, kept: existsSync(join(state, "move", "kept")) }).toEqual({ code: 1, kept: false });
    expect(error).toContain("has not ended");
    // Going back from half a reset is what the backup is for.
    expect(await restore(RUN, databasesOnly())).toMatchObject({ code: 0 });
  });

  test("leaves no list when who was deleted cannot be read", async () => {
    expect(await restore(RUN, { ...databasesOnly(), stopAt: "ask who is deleted" })).toMatchObject({
      code: 1,
      did: ["shut", "put out"],
    });
    expect(existsSync(list())).toBe(false);
  });

  test("stops when something started and stopped again meanwhile", async () => {
    const { code, did } = await restore(RUN, { ...databasesOnly(), passesBy: "load synapse-db" });
    expect({ code, last: did.at(-1) }).toEqual({ code: 1, last: "load synapse-db" });
  });

  test("is over once the new release is kept", async () => {
    expect(await restore([...NAMED, "--keep"], closedSite())).toMatchObject({ code: 0, did: [] });
    const { code, error, did } = await restore(RUN, databasesOnly());
    expect({ code, did }).toEqual({ code: 1, did: [] });
    expect(error).toContain("was kept");
  });

  test("cannot be broken off by keeping what is half restored", async () => {
    await restore(RUN, { ...databasesOnly(), stopAt: "load synapse-db" });
    expect(await restore([...NAMED, "--keep"], databasesOnly())).toMatchObject({ code: 1 });
  });

  test.each<[string, Partial<Stack>, string]>([
    ["something else runs", { running: [...DATABASES, "pds"] }, "more runs than may"],
    ["the backup is another stack's", { backup: { ...closedSite().backup, hostname: "other" } }, "not a backup of"],
    ["the backup lacks a volume", { files: closedSite().files.slice(0, -1) }, "the backup has no personas-jordan"],
  ])("refuses when %s", async (_, change, says) => {
    const { code, error, did } = await restore(RUN, { ...databasesOnly(), ...change });
    expect({ code, did }).toEqual({ code: 1, did: [] });
    expect(error).toContain(says);
  });
});

describe("the backup store's keys", () => {
  const folder = () => join(state, "private");
  test("are in a file only root reads, for as long as the command runs", async () => {
    await reset(NAMED, closedSite());
    expect(readFileSync(join(work, "done.keys"), "utf8")).toBe(`${join(folder(), "restic.env")} 600`);
    expect(statSync(folder()).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder())).toEqual([]);
  });

  test("go also when the command fails right after writing them", async () => {
    const temporary = join(work, "temporary");
    mkdirSync(temporary);
    writeFileSync(join(state, "cache"), "in the way of the folder made next");
    expect((await reset(NAMED, closedSite(), { TMPDIR: temporary })).code).not.toBe(0);
    expect([...readdirSync(folder()), ...readdirSync(temporary)]).toEqual([]);
  });

  test("of a killed run go at the next start, and so does what its drill had restored", async () => {
    mkdirSync(folder());
    mkdirSync(join(state, "drill.killed"));
    writeFileSync(join(folder(), "left"), "keys");
    await reset(["--target", "practice"], closedSite());
    expect(readdirSync(folder())).toEqual([]);
    expect(existsSync(join(state, "drill.killed"))).toBe(false);
  });
});
