// deploy/environments/k3s-staging/restore.sh against a kubectl that keeps a small cluster in a file: what comes before
// what, that every doubt stops it with the edge closed, and that a run which broke off can be run again.
// apps/api/src/wiring/k3s-backup.check.ts runs the backup's own scripts for real.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const K3S = "deploy/environments/k3s-staging";
const SET = "a".repeat(64);
const LIST = "b".repeat(64);
const CLAIMS = ["data-pds-0", "data-group-host-0", "data-rustfs-0"];

type Cluster = {
  restore: Record<string, string> | null;
  ids: Record<string, string>;
  lock: boolean;
  publicRule: boolean;
  databases: Record<string, string[]>;
  /** Claims by name, with the volume each has. */
  claims: Record<string, string>;
  jobs: string[];
  calls: string[];
};
/** What goes wrong, or is so, in one run. */
type Faults = {
  failing?: string[];
  unreadable?: string;
  chosen?: string;
  due?: string;
  oldEdge?: boolean;
  /** The restored database is from before the last schema that an earlier API cannot run on. */
  before?: boolean;
  /** Sealed values that the API's keys do not open. */
  closed?: boolean;
  /** A claim that names its volume and is not bound to it. */
  pending?: string;
  /** What the Job of the last list says. */
  saved?: string;
  /** The process ends at the call that holds this. */
  cutAt?: string;
};

const KUBECTL = `#!${process.execPath}
import { readFileSync, renameSync, writeFileSync } from "node:fs";
const file = process.env.FAKE_STATE, faults = JSON.parse(process.env.FAKE_FAULTS);
const c = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2).filter((each, at, all) => !["--kubeconfig", "--context", "-n"].includes(each) && !["--kubeconfig", "--context", "-n"].includes(all[at - 1]));
const line = args.join(" ").replace(/\\s+/g, " ");
// Whole or not at all, since the two sides of a pipe run at once.
const save = () => { writeFileSync(file + process.pid, JSON.stringify(c)); renameSync(file + process.pid, file); };
const end = (out = "", code = 0) => { save(); if (out) process.stdout.write(out + "\\n"); process.exit(code); };
const input = () => readFileSync(0, "utf8");
if (line.includes("get namespace kube-system")) end("uid-ours");
c.calls.push(line);
if (faults.cutAt && line.includes(faults.cutAt)) { save(); process.kill(process.ppid, "SIGKILL"); process.exit(1); }
if (faults.unreadable && line.includes(faults.unreadable)) { process.stderr.write("Unable to connect to the server\\n"); end("", 1); }
const [verb, kind, name] = args;
const patch = () => JSON.parse(args[args.indexOf("-p") + 1]);
if (line.startsWith("create configmap deploy-lock")) { if (c.lock) end("", 1); c.lock = true; end(); }
if (line.startsWith("delete configmap deploy-lock")) { c.lock = false; end(); }
if (line.startsWith("get configmap restore")) end(c.restore ? JSON.stringify({ data: c.restore }) : "");
if (line.startsWith("create configmap restore")) {
  c.restore = Object.fromEntries(args.filter((each) => each.startsWith("--from-literal=")).map((each) => each.slice(15).split(/=(.*)/s).slice(0, 2)));
  end();
}
if (line.startsWith("patch configmap restore")) { Object.assign(c.restore, patch().data); end(); }
if (line.startsWith("delete configmap restore")) { c.restore = null; end(); }
if (line.startsWith("get configmap ids")) end(line.includes("jsonpath") ? c.ids.PG_DATABASE : JSON.stringify({ data: c.ids }));
if (line.startsWith("patch configmap ids")) { Object.assign(c.ids, patch().data); end(); }
if (line.startsWith("get networkpolicy traefik ")) end(JSON.stringify({ spec: { ingress: [{ ports: [{ port: faults.oldEdge ? 8443 : 8444 }] }] } }));
if (line.startsWith("delete networkpolicy traefik-public")) { c.publicRule = false; end(); }
if (line.startsWith("apply ") && line.includes("phase=open")) { c.publicRule = true; end(); }
if (line.startsWith("get jobs -o json")) end('{"items":[]}');
if (line.startsWith("create job ")) { c.jobs.push(name); end(); }
if (line.startsWith("delete job ")) { c.jobs = c.jobs.filter((each) => each !== name); end(); }
if (line.startsWith("get job ")) {
  if (!c.jobs.includes(name)) end("", 1);
  if (faults.failing?.includes(name)) end(line.includes("conditions") ? "Failed" : "");
  end("1");
}
if (line.startsWith("logs job/last-list")) end(faults.saved ?? "saved deletions ${LIST}");
if (line.startsWith("wait ") && line.includes("pvc/")) end("", line.includes("pvc/" + faults.pending) ? 1 : 0);
if (line.startsWith("logs job/restore-choose")) end(faults.chosen ?? "set ${SET}\\ndeletions ${LIST}");
if (line.startsWith("get cluster.postgresql")) end(name + "-1");
if (line.startsWith("exec deployment/api ")) end("", faults.closed ? 1 : 0);
if (verb === "exec") {
  const on = c.databases[args[2].replace(/-1$/, "")];
  for (let at = 0; at < args.length; at += 1) {
    if (args[at] !== "-c" || args[at + 1] === "postgres") continue;
    const sql = args[at + 1];
    const made = /CREATE DATABASE (\\w+)/.exec(sql), renamed = /ALTER DATABASE (\\w+) RENAME TO (\\w+)/.exec(sql);
    if (sql.includes("FROM pg_database")) end(["postgres", ...on].join("\\n"));
    if (sql.includes("__drizzle_migrations")) end(faults.before ? "0" : "1");
    if (sql.includes("erasure_pending")) end(faults.due ?? "0");
    if (sql.includes("auth.session")) end("0");
    if (made) { if (on.includes(made[1])) end("", 1); on.push(made[1]); }
    if (renamed) { if (!on.includes(renamed[1]) || on.includes(renamed[2])) end("", 1); on.splice(on.indexOf(renamed[1]), 1, renamed[2]); }
  }
  end();
}
if (line.startsWith("get pvc ")) {
  if (!(name in c.claims)) end("", line.includes("--ignore-not-found") ? 0 : 1);
  end(line.includes("status.phase") ? c.claims[name] + (name === faults.pending ? " Pending" : " Bound") : line.includes("volumeName") ? c.claims[name] : JSON.stringify({ apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name }, spec: { accessModes: ["ReadWriteOnce"], storageClassName: "s", resources: {} } }));
}
if (line.startsWith("delete pvc ")) { delete c.claims[name]; end(); }
if (line.startsWith("get pv ")) end(JSON.stringify({ metadata: { name }, spec: { accessModes: [], storageClassName: "s", capacity: { storage: "1Gi" } } }));
if (line.startsWith("create -f -")) {
  const text = input();
  if (text.trimStart().startsWith("{")) {
    const made = JSON.parse(text);
    if (made.metadata.name in c.claims) end("", 1);
    c.claims[made.metadata.name] = made.spec.volumeName ?? "volume-of-" + c.restore.name + "-" + made.metadata.name;
  } else for (const [, kind, name] of text.matchAll(/kind: (Job|NetworkPolicy)\\nmetadata:\\n {2}name: (\\S+)/g)) {
    c.calls.push("made " + kind + " " + name);
    if (kind === "Job") c.jobs.push(name);
  }
  end();
}
if (line.startsWith("delete ") && line.endsWith("-f -")) { if (input().includes("kind: Job")) c.jobs = c.jobs.filter((each) => !each.startsWith("restore-")); end(); }
end();
`;

const SCHEMA =
  /unset\.sh\/schema: *"?([0-9]+)/.exec(
    readFileSync(join(root, "deploy/services/unset/kubernetes.yaml"), "utf8"),
  )?.[1] ?? "";

const made: string[] = [];
let repo = "";
const state = () => JSON.parse(readFileSync(join(repo, "state"), "utf8")) as Cluster;
const change = (by: (cluster: Cluster) => void) => {
  const cluster = state();
  by(cluster);
  writeFileSync(join(repo, "state"), JSON.stringify(cluster));
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "k3s-restore-"));
  made.push(repo);
  cpSync(join(root, K3S), join(repo, K3S), { recursive: true, filter: (path) => !path.includes("/local") });
  mkdirSync(join(repo, "bin"));
  writeFileSync(join(repo, "bin/kubectl"), KUBECTL);
  chmodSync(join(repo, "bin/kubectl"), 0o755);
  writeFileSync(join(repo, "config"), "");
  mkdirSync(join(repo, K3S, "local"));
  writeFileSync(join(repo, K3S, "local/cluster"), "CONTEXT=ours\nUID=uid-ours\n");
  writeFileSync(join(repo, K3S, "local/edge.yaml"), "");
  writeFileSync(
    join(repo, K3S, "local/app.yaml"),
    [
      ...["backup", "backup-files", "postgres-client", "release"].map((name) => `  name: ${name}-abcdefghij`),
      `          image: localhost:30500/unset/api@sha256:${"c".repeat(64)}`,
    ].join("\n"),
  );
  const cluster: Cluster = {
    ...{
      restore: null,
      ids: { PG_DATABASE: "unset_7", LEXICONS: "newer" },
      lock: false,
      publicRule: true,
      jobs: [],
      calls: [],
    },
    databases: { postgres: ["unset_7"], "plc-db": ["plc"], "ozone-db": ["ozone"] },
    claims: Object.fromEntries([...CLAIMS, "data-tap-0"].map((name) => [name, `first-${name}`])),
  };
  writeFileSync(join(repo, "state"), JSON.stringify(cluster));
});
afterAll(() => made.forEach((each) => rmSync(each, { recursive: true, force: true })));

async function restore(args: string[], faults: Faults = {}, env: Record<string, string> = {}) {
  const child = Bun.spawn(["bash", join(repo, K3S, "restore.sh"), ...args], {
    env: {
      ...{ PATH: `${join(repo, "bin")}:${process.env["PATH"]}`, HOME: repo, KUBECONFIG: join(repo, "config") },
      ...{ FAKE_STATE: join(repo, "state"), FAKE_FAULTS: JSON.stringify(faults), POLL_S: "0", ...env },
    },
    ...{ stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out, err };
}
const at = (what: string) => state().calls.findIndex((call) => call.includes(what));
/** Nothing that members had was touched, and nobody gets in. */
const untouched = () => {
  const { ids, databases, claims, publicRule } = state();
  expect(ids["PG_DATABASE"]).toBe("unset_7");
  expect(databases["postgres"]).toContain("unset_7");
  expect(databases["plc-db"]).toContain("plc");
  for (const each of CLAIMS) expect(claims[each]).toBe(`first-${each}`);
  expect(publicRule).toBe(false);
};

describe("a restore", () => {
  test("closes the edge, stops what writes, takes the last list, loads beside the old, and only then switches", async () => {
    const { code, err } = await restore(["start", "r1"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    const order = [
      ...["delete networkpolicy traefik-public", "delete deployment api", "delete statefulset tap", "get jobs -o json"],
      ...["create job last-list", "made Job restore-choose", "CREATE DATABASE unset_r1", "made Job restore-unset"],
      ...["made Job restore-rustfs", "ALTER DATABASE plc RENAME", "patch configmap ids", "delete pvc data-tap-0"],
    ].map(at);
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    const { restore: kept, ids, databases, claims, publicRule, lock } = state();
    expect(kept).toMatchObject({
      step: "switched",
      set: SET,
      deletions: LIST,
      "was-database": "unset_7",
      "levels-from": "unset_7",
    });
    expect(ids["PG_DATABASE"]).toBe("unset_r1");
    // What was there is there still.
    expect(databases).toEqual({
      ...{ postgres: ["unset_7", "unset_r1"], "plc-db": ["plc_before_r1", "plc"] },
      "ozone-db": ["ozone_before_r1", "ozone"],
    });
    for (const each of CLAIMS) {
      expect(claims[each]).toBe(`volume-of-r1-${each}-restored`);
      expect(kept?.[`was-${each}`]).toBe(`first-${each}`);
    }
    expect(state().calls.some((call) => call.includes("DROP DATABASE") || call.startsWith("delete pv "))).toBe(false);
    expect({ publicRule, lock }).toEqual({ publicRule: false, lock: false });
  });

  test("without a last list goes no further, and one of before does not take its place", async () => {
    for (const faults of [{ failing: ["last-list"] }, { saved: "saved" }]) {
      const { code, err } = await restore(["start", "r1"], faults);
      expect(code).not.toBe(0);
      expect(err).toContain("members who left would come back");
      expect(at("made Job")).toBe(-1);
      untouched();
      change((cluster) => (cluster.restore = null));
    }
    // Another list than the one just saved is no choice.
    const other = await restore(["start", "r1"], { chosen: `set ${SET}\ndeletions ${"c".repeat(64)}` });
    expect(other.err).toContain("not the last list");
    untouched();
  });

  test("of a lost database takes no list from the one in use and asks it nothing", async () => {
    const { code } = await restore(["start-lost", "r1"], { unreadable: "create job last-list" });
    expect(code).toBe(0);
    expect(at("create job last-list")).toBe(-1);
    expect(state().restore).toMatchObject({ deletions: LIST, "levels-from": "none", "was-database": "unset_7" });
  });

  test.each([
    ["the choice fails", { failing: ["restore-choose"] }],
    ["the choice names no list", { chosen: `set ${SET}` }],
    ["one of the loads fails", { failing: ["restore-group-host"] }],
  ] as [string, Faults][])("when %s, changes nothing and starts again under another name", async (_, faults) => {
    expect((await restore(["start", "r1"], faults)).code).not.toBe(0);
    untouched();
    expect((await restore(["start", "r1"])).err).toContain("Choose another name");
    expect((await restore(["open"])).err).toContain("the edge stays closed");
    expect((await restore(["start", "r2"])).code).toBe(0);
    expect(state().ids["PG_DATABASE"]).toBe("unset_r2");
  });

  test.each(["get configmap restore", "get configmap ids", "get networkpolicy traefik"])(
    "stops when it cannot read (%s)",
    async (unreadable) => {
      expect((await restore(["start", "r1"], { unreadable })).code).not.toBe(0);
      expect(at("delete deployment")).toBe(-1);
    },
  );

  test("needs an edge that it can close", async () => {
    expect((await restore(["start", "r1"], { oldEdge: true })).err).toContain("no way in of its own to close");
    expect(at("delete deployment")).toBe(-1);
  });

  test.each([
    "delete pvc data-group-host-0 --wait",
    "RENAME TO plc_before_r1",
    "RENAME TO ozone",
    "patch configmap ids",
  ])("cut off while it switches (%s), goes on where it was", async (cutAt) => {
    expect((await restore(["start", "r1"], { cutAt })).code).not.toBe(0);
    expect(state().restore).toMatchObject({ step: "switching" });
    change((cluster) => (cluster.lock = false));
    expect((await restore(["open"])).err).toContain('is at "switching"');
    expect((await restore(["start", "r2"])).err).toContain('is at "switching"');
    const { code, err } = await restore(["start", "r1"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    const { ids, databases, claims } = state();
    expect(ids["PG_DATABASE"]).toBe("unset_r1");
    expect(databases["plc-db"]?.toSorted()).toEqual(["plc", "plc_before_r1"]);
    expect(databases["ozone-db"]?.toSorted()).toEqual(["ozone", "ozone_before_r1"]);
    for (const each of CLAIMS) expect(claims[each]).toBe(`volume-of-r1-${each}-restored`);
  });

  test("waits until each claim has the volume meant, also when it is run again", async () => {
    const pending = { pending: "data-group-host-0" };
    for (const _ of [1, 2]) {
      const { code, err } = await restore(["start", "r1"], pending);
      expect(code).not.toBe(0);
      expect(err).toContain("data-group-host-0 is not bound");
      expect(state()).toMatchObject({ restore: { step: "switching" }, ids: { PG_DATABASE: "unset_7" } });
    }
    expect((await restore(["start", "r1"])).code).toBe(0);
  });

  test("has the lexicons published again, as the restored PDS may have older ones", async () => {
    await restore(["start", "r1"]);
    expect(state().ids["LEXICONS"] ?? null).toBeNull();
  });

  test.each(["start r1", "start-lost r1", "back", "open"])(
    "reads nothing before it has the lock (%s)",
    async (command) => {
      await restore(["start", "r0"]);
      change((cluster) => {
        cluster.lock = true;
        cluster.calls = [];
      });
      expect((await restore(command.split(" "))).err).toContain("A deployment or a restore runs");
      expect(state().calls).toHaveLength(1);
      expect(state().lock).toBe(true);
    },
  );

  test("goes back only by a clear answer, and says so only then", async () => {
    await restore(["start", "r1"]);
    const { code, out } = await restore(["back"], { unreadable: "FROM pg_database" });
    expect(code).not.toBe(0);
    expect(out).not.toContain("as it was before");
    expect(state()).toMatchObject({ restore: { step: "going-back" }, publicRule: false });
    expect((await restore(["open"])).code).not.toBe(0);
    expect((await restore(["start", "r2"])).code).not.toBe(0);
    expect((await restore(["back"])).code).toBe(0);
    untouched();
  });

  test.each(["delete pvc data-rustfs-0 --wait", "RENAME TO plc_r1", "RENAME TO ozone", "patch configmap ids"])(
    "cut off on the way back (%s), goes on where it was",
    async (cutAt) => {
      expect((await restore(["start", "r1"])).code).toBe(0);
      expect((await restore(["back"], { cutAt })).code).not.toBe(0);
      expect(state().restore).toMatchObject({ step: "going-back" });
      change((cluster) => (cluster.lock = false));
      expect((await restore(["back"])).code).toBe(0);
      untouched();
      expect(state().databases["plc-db"]?.toSorted()).toEqual(["plc", "plc_r1"]);
      expect(state().databases["ozone-db"]?.toSorted()).toEqual(["ozone", "ozone_r1"]);
    },
  );

  test("goes back to exactly what was there", async () => {
    await restore(["start", "r1"]);
    const { code, err } = await restore(["back"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    untouched();
    expect(state().databases["plc-db"]?.toSorted()).toEqual(["plc", "plc_r1"]);
    expect(state().restore).toMatchObject({ step: "back" });
  });
});

describe("the schema of what was restored", () => {
  test("is kept under its new name as it is used, so deploy.sh refuses a release from before it", async () => {
    await restore(["start", "r1"]);
    expect(state().ids).toMatchObject({ PG_DATABASE: "unset_r1", "SCHEMA.unset_r1": SCHEMA });
    expect(state().calls.filter((call) => call.startsWith("patch configmap ids"))).toHaveLength(1);
  });

  test("is not kept when the backup is from before it, so such a release may start on it", async () => {
    await restore(["start", "r1"], { before: true });
    expect(state().ids["PG_DATABASE"]).toBe("unset_r1");
    expect(state().ids["SCHEMA.unset_r1"] ?? null).toBeNull();
  });

  test("that cannot be read stops the switch, and the same start goes on later", async () => {
    const { code } = await restore(["start", "r1"], { unreadable: "__drizzle_migrations" });
    expect(code).not.toBe(0);
    expect(state()).toMatchObject({ ids: { PG_DATABASE: "unset_7" }, restore: { step: "switching" } });
    expect((await restore(["start", "r1"])).code).toBe(0);
    expect(state().ids).toMatchObject({ PG_DATABASE: "unset_r1", "SCHEMA.unset_r1": SCHEMA });
  });

  test("restore.sh knows the one the manifest names", async () => {
    expect(SCHEMA).toMatch(/^[0-9]{14}$/);
    const script = await Bun.file(join(root, K3S, "restore.sh")).text();
    expect(/^schemas="([0-9 ]+)"$/m.exec(script)?.[1]?.split(" ").at(-1)).toBe(SCHEMA);
  });
});

describe("the edge", () => {
  test.each(["patch configmap restore", "phase=open", "delete configmap restore"])(
    "once it opens can only be opened, wherever that was cut off (%s)",
    async (cutAt) => {
      await restore(["start", "r1"]);
      change((cluster) => (cluster.calls = []));
      // The first patch notes from where, the second that it opens.
      expect(
        (await restore(["open"], { cutAt: cutAt.startsWith("patch") ? '"step": "opening"' : cutAt })).code,
      ).not.toBe(0);
      change((cluster) => (cluster.lock = false));
      if (cutAt.startsWith("patch")) {
        expect(state()).toMatchObject({ publicRule: false, restore: { step: "switched" } });
        return;
      }
      expect(state().restore).toMatchObject({ step: "opening" });
      for (const args of [["back"], ["start", "r2"], ["start-lost", "r2"]]) {
        const { code, err } = await restore(args);
        expect(code).not.toBe(0);
        expect(err).toContain('is at "opening"');
      }
      expect(state().ids["PG_DATABASE"]).toBe("unset_r1");
      expect(at("delete deployment")).toBe(-1);
      // It was fit to open when it began, and nobody could deploy or go back since.
      const { code, out } = await restore(["open"], { due: "1" });
      expect(code).toBe(0);
      expect(out).toContain("plc_before_r1");
      expect(state()).toMatchObject({ publicRule: true, restore: null });
    },
  );

  test("stays closed while the API's keys do not open what came back, unless a person said so", async () => {
    await restore(["start", "r1"]);
    const { code, err } = await restore(["open"], { closed: true });
    expect(code).not.toBe(0);
    expect(err).toContain("do not open everything");
    expect(state()).toMatchObject({ publicRule: false, lock: false });
    const asked = await restore(["open"], { closed: true }, { RESTORE_WITHOUT_KEYS: "yes" });
    expect(asked.code).toBe(0);
    expect(asked.err).toContain("WITHOUT");
  });

  test.each([
    ["deletions are due", { due: "1" }, "still to delete again: 1"],
    ["the database does not answer", { unreadable: "erasure_pending" }, "Could not ask"],
    ["there is a sign", { failing: ["restore-look"] }, "Something needs somebody"],
    ["a service does not run", { unreadable: "rollout status statefulset/pds" }, "does not run"],
  ] as [string, Faults, string][])("stays closed while %s", async (_, faults, said) => {
    await restore(["start", "r1"]);
    const { code, err } = await restore(["open"], faults);
    expect(code).not.toBe(0);
    expect(err).toContain(said);
    expect(state()).toMatchObject({ publicRule: false, lock: false, restore: { step: "switched" } });
  });

  test("opens last, and what was replaced is named", async () => {
    await restore(["start", "r1"]);
    const { code, out } = await restore(["open"]);
    expect(code).toBe(0);
    expect(state()).toMatchObject({ publicRule: true, restore: null, lock: false });
    for (const each of ["unset_7", "plc_before_r1", "first-data-pds-0"]) expect(out).toContain(each);
    expect(at("create job restore-look")).toBeLessThan(at("phase=open"));
  });
});
