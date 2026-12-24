// The backup's own small scripts (deploy/environments/k3s-staging/backup) with a restic that answers from a file: which
// snapshots a restore takes and a night keeps, and that a list which cannot be read is never an empty one.
// apps/api/src/wiring/k3s-backup.check.ts runs them on real stores.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scripts = new URL("../deploy/environments/k3s-staging/backup/", import.meta.url).pathname;
const DAY = 86_400_000;
const made: string[] = [];
let dir = "";
type Snapshot = { id: string; time: string; tags: string[]; summary?: { total_bytes_processed: number } };
const id = (letter: string) => letter.repeat(64);
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const snapshot = (letter: string, tag: string, days: number, bytes?: number): Snapshot => ({
  ...{ id: id(letter), time: ago(days), tags: [tag] },
  ...(bytes === undefined ? {} : { summary: { total_bytes_processed: bytes } }),
});
const TARGETS = ["databases", "pds", "group-host", "rustfs"];
const night = (days: number, letters = "1234") => TARGETS.map((tag, n) => snapshot(letters[n] ?? "", tag, days));
const SET = snapshot("5", "set", 2);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "k3s-backup-"));
  made.push(dir);
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "volume"));
  writeFileSync(join(dir, "asked"), "");
  writeFileSync(
    join(dir, "restic.sh"),
    `echo "$*" >> ${dir}/asked
case "$*" in
  snapshots*) cat ${dir}/list ;;
  dump*) printf 'databases ${id("1")}\\npds ${id("2")}\\ngroup-host ${id("3")}\\nrustfs ${id("4")}\\n' ;;
  stats*) exit 1 ;;
esac\n`,
  );
});
afterAll(() => made.forEach((each) => rmSync(each, { recursive: true, force: true })));

/** Runs one script with its folders in this test's own; \`broken\` is a program that fails when asked for the word. */
async function run(name: string, list: Snapshot[], env: Record<string, string> = {}, broken?: [string, string]) {
  writeFileSync(join(dir, "list"), JSON.stringify(list));
  if (broken !== undefined) {
    const [program, word] = broken;
    const real = Bun.which(program) ?? "";
    writeFileSync(
      join(dir, "bin", program),
      `#!/bin/sh\ncase "$*" in *'${word}'*) exit 1 ;; esac\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
  }
  // In one pass: on Linux this test's own folder is in /tmp too.
  const here = (text: string) =>
    text.replaceAll(/\/(?:backup|tmp)\/|\/volume/g, (path) => (path === "/volume" ? `${dir}/volume` : `${dir}/`));
  for (const each of ["set.sh", name]) writeFileSync(join(dir, each), here(readFileSync(join(scripts, each), "utf8")));
  const child = Bun.spawn(["/bin/sh", join(dir, name)], {
    env: { PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, ...env },
    ...{ stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out, err, asked: readFileSync(join(dir, "asked"), "utf8") };
}
const taken = (list: string) => `set ${id("5")}\ndeletions ${list}\n`;

test("a restore takes the list it had saved, whatever the clocks say", async () => {
  const lists = [snapshot("a", "deletions", 0, 40), snapshot("b", "deletions", -1, 40)];
  const last = { RESTORE_DELETIONS: id("a") };
  expect(await run("choose.sh", [...night(2), SET, ...lists], last)).toMatchObject({ code: 0, out: taken(id("a")) });
  const gone = await run("choose.sh", [...night(2), SET], last);
  expect(gone).toMatchObject({ code: 1, out: "" });
  expect(gone.err).toContain("not in the store");
});

test("of a lost database the newest list that names somebody counts, and none is said to be none", async () => {
  const empty = snapshot("b", "deletions", 0, 2);
  const real = [snapshot("a", "deletions", 1, 40), snapshot("c", "deletions", 1.5, 40)];
  expect(await run("choose.sh", [...night(2), SET, ...real, empty])).toMatchObject({ code: 0, out: taken(id("a")) });
  const none = await run("choose.sh", [...night(2), SET, empty]);
  expect(none).toMatchObject({ code: 0, out: taken("none") });
  expect(none.err).toContain("WITHOUT");
  // One that does not say how long it is could be either.
  expect((await run("choose.sh", [...night(2), SET, snapshot("d", "deletions", 0)])).code).not.toBe(0);
});

test("no set is taken from before what the list of deleted accounts goes back to", async () => {
  const old = [...night(43), { ...SET, time: ago(43) }];
  const { code, err } = await run("choose.sh", [...old, snapshot("a", "deletions", 0, 40)], {
    RESTORE_DELETIONS: id("a"),
  });
  expect(code).not.toBe(0);
  expect(err).toContain("over six weeks older");
});

test("a night forgets nothing that a set names, and nothing at all when the sets cannot be listed", async () => {
  const nights = Array.from({ length: 9 }, (_, n) => snapshot(String.fromCharCode(97 + n), "pds", n + 1));
  const all = [...night(20), { ...SET, time: ago(0) }, ...nights];
  const whole = await run("prune.sh", all);
  const forgotten = (asked: string) => asked.split("\n").filter((line) => /^forget [a-z0-9]{64}/.test(line));
  expect(forgotten(whole.asked)).toEqual([`forget ${id("i")} ${id("h")}`]);
  writeFileSync(join(dir, "asked"), "");
  const broken = await run("prune.sh", all, {}, ["jq", '.[] | select(.tags == ["set"]) | .id']);
  expect(broken.code).not.toBe(0);
  expect(forgotten(broken.asked)).toEqual([]);
  expect(broken.asked).not.toContain("prune");
});

test("a store whose size cannot be read is not one with room", async () => {
  const { code } = await run("prune.sh", [...night(0), { ...SET, time: ago(0) }], { BACKUP_STORE_BYTES: "1000" });
  expect(code).not.toBe(0);
});

test("copies from before last night make no new set", async () => {
  const saved = (asked: string) => asked.includes("--tag set --stdin");
  expect(saved((await run("set.sh", night(0.5))).asked)).toBe(true);
  writeFileSync(join(dir, "asked"), "");
  expect(saved((await run("set.sh", night(2))).asked)).toBe(false);
});

test("a volume that cannot be looked into is not an empty one", async () => {
  expect((await run("empty.sh", [])).code).toBe(0);
  expect((await run("empty.sh", [], {}, ["find", "volume"])).code).not.toBe(0);
});

test("a load waits for a server that does not answer a new pod yet, and stops when none ever does", async () => {
  const tool = (name: string, text: string) =>
    writeFileSync(join(dir, "bin", name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  const load = readFileSync(join(scripts, "load.sh"), "utf8").replaceAll("/run/secrets/", `${dir}/`);
  writeFileSync(join(dir, "load.sh"), load.replaceAll("/data/", `${dir}/`));
  writeFileSync(join(dir, "pg_plc_password"), "made-up");
  tool("sleep", "exit 0");
  // It says that the database is not empty, which stops the load at its first question.
  tool("psql", `echo asked >> ${dir}/asked; echo 1`);
  const go = async (answersAt: number) => {
    writeFileSync(join(dir, "asked"), "");
    writeFileSync(join(dir, "tries"), "");
    tool("pg_isready", `echo try >> ${dir}/tries; [ $(wc -l < ${dir}/tries) -ge ${answersAt} ]`);
    const child = Bun.spawn(["bash", join(dir, "load.sh"), "plc"], {
      env: { PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, RESTORE_DATABASE: "plc_r1" },
      ...{ stdin: "ignore", stdout: "ignore", stderr: "pipe" },
    });
    const err = await new Response(child.stderr).text();
    return { code: await child.exited, err, asked: readFileSync(join(dir, "asked"), "utf8") };
  };
  const late = await go(3);
  expect(late.asked).toBe("asked\n");
  expect(late.err).toContain("not empty");
  const never = await go(1_000);
  expect(never).toMatchObject({ code: 1, asked: "" });
  expect(never.err).toContain("does not answer");
});

test("the tables end-sessions.ts empties are those of the versions the manifest pins", async () => {
  // Another version: read its tables, correct both lists there, run `bun run check:k3s-backup`, and only then this.
  const manifest = await Bun.file(new URL("../deploy/services/atproto/kubernetes.yaml", import.meta.url)).text();
  const pinned = (image: string) => [
    ...new Set([...manifest.matchAll(new RegExp(`/${image}@sha256:(\\w+)`, "g"))].map((each) => each[1])),
  ];
  expect(pinned("pds")).toEqual(["56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93"]);
  expect(pinned("group-host")).toEqual(["9d16c0e1245e305000f61be137b8e4901bf24ce0079f7ecf930491494f2b5e5b"]);
});
