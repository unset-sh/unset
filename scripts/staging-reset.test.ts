// The staging reset's command (deploy/environments/staging/reset/reset.sh): what it refuses, that counting is the
// default, and the order in which it deletes. Docker is a stub on PATH that writes down what it was asked; the parts
// themselves are tested where their database and PDS are (packages/db/src/staging-reset.integration.test.ts,
// apps/api/src/libs/atproto/staging-reset-spaces.check.ts).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refusal } from "../deploy/environments/staging/reset/fresh-backup.ts";

const reset = join(import.meta.dir, "..", "deploy", "environments", "staging", "reset", "reset.sh");
const restore = join(reset, "..", "restore.sh");
const SNAPSHOT = "0123abcd";
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

type Stack = {
  readonly running: readonly string[];
  readonly stopped: readonly string[];
  readonly closed: string;
  readonly backup: { readonly hostname: string; readonly time: string };
  readonly files: readonly string[];
};
const closedSite = (): Stack => ({
  running: ["postgres", "rustfs", "synapse"],
  stopped: ["web", "api", "indexer", "graph-worker", "plugin-worker", "pds", "tap"],
  closed: minutesAgo(60),
  backup: { hostname: "practice", time: minutesAgo(30) },
  files: ["/data/dumps/unset.dump", "/data/dumps/openfga.dump", "/data/pds", "/data/rustfs"],
});

const DOCKER = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const stack = JSON.parse(readFileSync(process.env.STUB_STACK, "utf8"));
const did = (what) => appendFileSync(process.env.STUB_DONE, what + "\\n");
const line = args.join(" ");
if (args[0] === "ps") {
  const service = /service=(\\S+)/.exec(line)?.[1];
  const volume = /volume=practice_(\\S+)-data/.exec(line)?.[1];
  if (service === undefined) {
    console.log((volume === undefined ? stack.running : stack.running.filter((one) => one === volume)).join("\\n"));
    process.exit(0);
  }
  const all = args.includes("-a") ? [...stack.running, ...stack.stopped] : stack.running;
  if (line.includes("project=practice") && all.includes(service)) console.log(service);
} else if (args[0] === "inspect") {
  console.log(line.includes("FinishedAt") ? stack.closed : "pds-image");
} else if (line.includes("snapshots --json")) {
  console.log(JSON.stringify([stack.backup]));
} else if (line.includes("restic") && line.includes(" ls ")) {
  console.log(stack.files.join("\\n"));
} else if (line.includes("fresh-backup.ts")) {
  const script = /-v (\\S+?fresh-backup.ts):/.exec(line)[1];
  const { exitCode } = Bun.spawnSync(["bun", script, ...args.slice(args.indexOf("/fresh-backup.ts") + 1)], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(exitCode);
} else if (/ dump \\S+ \\/data/.test(line)) console.log("-- a dump");
else if (line.includes("pg_restore")) did("load a database");
else if (line.includes(" restore ")) did("volume " + args.at(-4));
else if (line.includes("_valkey-queue-data:")) did("queue");
else if (line.includes("reset-spaces.ts")) did(args.includes("--run") ? "spaces" : "count spaces");
else if (args[0] === "exec" && args.includes("rustfs")) did(args.includes("--run") ? "plugin-data" : "count plugin-data");
else if (line.includes("_tap-data:")) did("tap");
else if (line.includes("end=COMMIT")) did("database");
else if (line.includes("end=ROLLBACK")) did("count database");
`;

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "stub-docker-"));
  for (const [name, text] of [
    ["docker", DOCKER],
    ["flock", "#!/bin/sh\n"],
  ] as const) {
    writeFileSync(join(work, name), text);
    chmodSync(join(work, name), 0o755);
  }
  writeFileSync(join(work, "key"), "key\n");
  // The backup's own file, with empty lists written so that the Mac's bash 3.2 reads them too.
  const common = readFileSync(join(reset, "..", "..", "backup", "common.sh"), "utf8");
  writeFileSync(join(work, "common.sh"), common.replace(/"\$\{(network|options)\[@\]\}"/g, '${$1[@]+"${$1[@]}"}'));
  const settings = {
    COMPOSE_PROJECT: "practice",
    BACKUP_TARGETS: join(reset, "..", "..", "backup", "targets"),
    BACKUP_DIR: join(work, "state", "work"),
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

async function run(args: readonly string[], stack = closedSite(), script = reset) {
  const [file, done] = [join(work, "stack.json"), join(work, "done")];
  writeFileSync(file, JSON.stringify(stack));
  writeFileSync(done, "");
  const child = Bun.spawn(["bash", script, ...args], {
    env: {
      PATH: `${work}:${process.env.PATH ?? ""}`,
      BACKUP_SCRIPTS: work,
      BACKUP_ENV: join(work, "env"),
      STUB_STACK: file,
      STUB_DONE: done,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return { code, error, did: readFileSync(done, "utf8").split("\n").filter(Boolean) };
}
const COUNTS = ["count database", "count spaces", "count plugin-data"];
const DO_IT = ["--target", "practice", "--backup", SNAPSHOT, "--run"];

test("it only counts, unless it is told to run", async () => {
  expect(await run(["--target", "practice"])).toMatchObject({ code: 0, did: COUNTS });
  expect(await run(["--target", "practice", "--backup", SNAPSHOT])).toMatchObject({ code: 0, did: COUNTS });
});

test("it counts first, and the database goes last, which says who the members are", async () => {
  expect(await run(DO_IT)).toMatchObject({ code: 0, did: [...COUNTS, "spaces", "plugin-data", "tap", "database"] });
});

test.each<[string, string[]]>([
  ["no stack", ["--backup", SNAPSHOT, "--run"]],
  ["no backup", ["--target", "practice", "--run"]],
  ["whatever backup came last", ["--target", "practice", "--backup", "latest", "--run"]],
  ["an unknown word", ["--target", "practice", "--force"]],
])("it refuses %s", async (_, args) => {
  expect(await run(args)).toMatchObject({ code: 2, did: [] });
});

test.each<[string, Partial<Stack>, string]>([
  ["the site still runs", { running: [...closedSite().running, "api"] }, "api is running"],
  ["the PDS still runs", { running: [...closedSite().running, "pds"] }, "pds is running"],
  [
    "the backup is another stack's",
    { backup: { hostname: "other", time: minutesAgo(30) } },
    "not a backup of practice",
  ],
  [
    "the backup is from before",
    { backup: { hostname: "practice", time: minutesAgo(90) } },
    "before the site was closed",
  ],
  ["the backup is without the old permissions", { files: ["/data/dumps/unset.dump", "/data/pds"] }, "openfga.dump"],
  ["nothing says when the site closed", { stopped: ["pds"], closed: "" }, "cannot be told when"],
])("it deletes nothing when %s", async (_, change, says) => {
  const { code, error, did } = await run(DO_IT, { ...closedSite(), ...change });
  expect({ code, did }).toEqual({ code: 1, did: [] });
  expect(error).toContain(says);
});

test("it refuses a stack that the backup's settings are not for", async () => {
  const { code, error, did } = await run(["--target", "elsewhere"]);
  expect({ code, did }).toEqual({ code: 1, did: [] });
  expect(error).toContain("not elsewhere");
});

test("a backup older than six hours is refused, however long the site has been closed", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const at = (time: string) => refusal([{ hostname: "practice", time }], "practice", ["2026-12-24T01:00:00Z"], now);
  expect(at("2026-12-24T07:00:00.5+01:00")).toBeNull();
  expect(at("2026-12-24T05:59:00Z")).toContain("six hours");
  expect(refusal([], "practice", ["2026-12-24T01:00:00Z"], now)).toContain("no single backup");
});

const databasesOnly = (): Stack => {
  const { running, stopped, ...rest } = closedSite();
  const files = ["unset", "synapse", "plc", "ozone"].map((name) => `/data/dumps/${name}.dump`);
  const volumes = [
    "pds",
    "group-host",
    "rustfs",
    ...["maya", "kenji", "amara", "jordan"].map((who) => `personas-${who}`),
  ];
  return {
    ...rest,
    running: ["postgres", "synapse", "plc", "ozone"],
    stopped: [...stopped, ...running],
    files: [...files, ...volumes.map((name) => `/data/${name}`)],
  };
};
const BACK = ["--target", "practice", "--backup", SNAPSHOT];

test("going back changes nothing unless it is told to run", async () => {
  expect(await run(BACK, databasesOnly(), restore)).toMatchObject({ code: 0, did: [] });
});

test("going back loads every database and volume, then empties what the old release cannot read", async () => {
  const { code, did } = await run([...BACK, "--run"], databasesOnly(), restore);
  expect(code).toBe(0);
  expect(did.filter((one) => one === "load a database")).toHaveLength(4);
  expect(did.filter((one) => one.startsWith("volume "))).toHaveLength(7);
  expect(did.slice(-2)).toEqual(["queue", "tap"]);
});

test.each<[string, Partial<Stack>, string]>([
  ["something else runs", { running: [...databasesOnly().running, "pds"] }, "more than the databases runs"],
  [
    "the backup is another stack's",
    { backup: { hostname: "other", time: minutesAgo(30) } },
    "not a backup of practice",
  ],
  ["the backup lacks a volume", { files: databasesOnly().files.slice(0, -1) }, "the backup has no personas-jordan"],
])("going back refuses when %s", async (_, change, says) => {
  const { code, error, did } = await run([...BACK, "--run"], { ...databasesOnly(), ...change }, restore);
  expect({ code, did }).toEqual({ code: 1, did: [] });
  expect(error).toContain(says);
});
