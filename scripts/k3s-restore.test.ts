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
  /** The process ends at the call that holds this. */
  cutAt?: string;
};

const KUBECTL = `#!${process.execPath}
import { readFileSync, writeFileSync } from "node:fs";
const file = process.env.FAKE_STATE, faults = JSON.parse(process.env.FAKE_FAULTS);
const c = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2).filter((each, at, all) => !["--kubeconfig", "--context", "-n"].includes(each) && !["--kubeconfig", "--context", "-n"].includes(all[at - 1]));
const line = args.join(" ").replace(/\\s+/g, " ");
const end = (out = "", code = 0) => { writeFileSync(file, JSON.stringify(c)); if (out) process.stdout.write(out + "\\n"); process.exit(code); };
const input = () => readFileSync(0, "utf8");
if (line.includes("get namespace kube-system")) end("uid-ours");
c.calls.push(line);
if (faults.cutAt && line.includes(faults.cutAt)) { writeFileSync(file, JSON.stringify(c)); process.kill(process.ppid, "SIGKILL"); process.exit(1); }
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
if (line.startsWith("logs job/restore-choose")) end(faults.chosen ?? "set ${SET}\\ndeletions ${LIST}");
if (line.startsWith("get cluster.postgresql")) end(name + "-1");
if (verb === "exec") {
  const on = c.databases[args[2].replace(/-1$/, "")];
  for (let at = 0; at < args.length; at += 1) {
    if (args[at] !== "-c" || args[at + 1] === "postgres") continue;
    const sql = args[at + 1];
    const has = /WHERE datname = '(\\w+)'/.exec(sql), made = /CREATE DATABASE (\\w+)/.exec(sql), renamed = /ALTER DATABASE (\\w+) RENAME TO (\\w+)/.exec(sql);
    if (has) end(on.includes(has[1]) ? "1" : "0");
    if (sql.includes("erasure_pending")) end(faults.due ?? "0");
    if (sql.includes("auth.session")) end("0");
    if (made) { if (on.includes(made[1])) end("", 1); on.push(made[1]); }
    if (renamed) { if (!on.includes(renamed[1]) || on.includes(renamed[2])) end("", 1); on.splice(on.indexOf(renamed[1]), 1, renamed[2]); }
  }
  end();
}
if (line.startsWith("get pvc ")) {
  if (!(name in c.claims)) end("", line.includes("--ignore-not-found") ? 0 : 1);
  end(line.includes("volumeName") ? c.claims[name] : JSON.stringify({ apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name }, spec: { accessModes: ["ReadWriteOnce"], storageClassName: "s", resources: {} } }));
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
    ...{ restore: null, ids: { PG_DATABASE: "unset_7" }, lock: false, publicRule: true, jobs: [], calls: [] },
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

  test("without a last list goes no further, unless a person said so", async () => {
    const { code, err } = await restore(["start", "r1"], { failing: ["last-list"] });
    expect(code).not.toBe(0);
    expect(err).toContain("members who left would come back");
    expect(at("made Job")).toBe(-1);
    untouched();
    const asked = await restore(["start", "r2"], { failing: ["last-list"] }, { RESTORE_WITHOUT_LAST_LIST: "yes" });
    expect(asked.code).toBe(0);
    expect(asked.err).toContain("WITHOUT a last list");
    // The list may have failed at the backup store alone: what the database in use knows of members' pages still counts.
    expect(state().restore).toMatchObject({ "without-last-list": "yes", "levels-from": "unset_7" });
  });

  test("goes by the restored levels alone only when the database in use cannot be read", async () => {
    const lost = { failing: ["last-list"], unreadable: "FROM app.member" };
    const { code, err } = await restore(["start", "r1"], lost, { RESTORE_WITHOUT_LAST_LIST: "yes" });
    expect({ code, err }).toMatchObject({
      code: 0,
      err: expect.stringContaining("who closed their page since") as string,
    });
    expect(state().restore).toMatchObject({ "levels-from": "none" });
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
    expect((await restore(["open"])).code).not.toBe(0);
    expect((await restore(["start", "r2"])).err).toContain('is at "switching"');
    change((cluster) => (cluster.lock = false));
    const { code, err } = await restore(["start", "r1"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    const { ids, databases, claims } = state();
    expect(ids["PG_DATABASE"]).toBe("unset_r1");
    expect(databases["plc-db"]?.toSorted()).toEqual(["plc", "plc_before_r1"]);
    expect(databases["ozone-db"]?.toSorted()).toEqual(["ozone", "ozone_before_r1"]);
    for (const each of CLAIMS) expect(claims[each]).toBe(`volume-of-r1-${each}-restored`);
  });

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

describe("the edge", () => {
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
