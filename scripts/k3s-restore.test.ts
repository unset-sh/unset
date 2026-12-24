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
  /** The backup's CronJobs that start nothing now. */
  paused: string[];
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

// Every command of the script starts one of these, so it is bash alone, and this process keeps the cluster and answers.
const KUBECTL = String.raw`#!/bin/bash
exec 3<>"/dev/tcp/127.0.0.1/$FAKE_PORT"
input=""
if [[ " $* " == *" -f - "* ]]; then IFS= read -r -d '' input || :; fi
printf '%s\0' "$#" "$@" "$input" >&3
IFS= read -r -d '' code <&3
IFS= read -r -d '' answer <&3
if [[ $code == cut ]]; then kill -9 "$PPID"; exit 1; fi
if [[ $code == away ]]; then echo "Unable to connect to the server" >&2; exit 1; fi
if [[ -n $answer ]]; then printf '%s\n' "$answer"; fi
exit "$code"
`;
const NUL = "\0";

type Asked = { c: Cluster; faults: Faults; args: string[]; line: string; name: string; input: string };
/** What it prints; nothing is an empty answer, and false is the exit code 1. */
type Answer = string | false | undefined;
const json = (value: unknown) => JSON.stringify(value);
const patchOf = (args: string[]) =>
  (JSON.parse(args[args.indexOf("-p") + 1] ?? "") as { data: Record<string, string> }).data;

/** What the kubectl of these tests knows, by how a command begins. */
const KNOWN: [string, (asked: Asked) => Answer][] = [
  ["create configmap deploy-lock", ({ c }) => (c.lock ? false : void (c.lock = true))],
  ["delete configmap deploy-lock", ({ c }) => void (c.lock = false)],
  ["get configmap restore", ({ c }) => (c.restore === null ? "" : json({ data: c.restore }))],
  [
    "create configmap restore",
    ({ c, args }) => {
      const given = args.filter((each) => each.startsWith("--from-literal=")).map((each) => each.slice(15));
      c.restore = Object.fromEntries(given.map((each) => [each.replace(/=.*/s, ""), each.replace(/^[^=]*=/, "")]));
      return undefined;
    },
  ],
  ["patch configmap restore", ({ c, args }) => void Object.assign(c.restore ?? {}, patchOf(args))],
  ["delete configmap restore", ({ c }) => void (c.restore = null)],
  ["get configmap ids", ({ c, line }) => (line.includes("jsonpath") ? c.ids["PG_DATABASE"] : json({ data: c.ids }))],
  ["patch configmap ids", ({ c, args }) => void Object.assign(c.ids, patchOf(args))],
  [
    "get networkpolicy traefik ",
    ({ faults }) => json({ spec: { ingress: [{ ports: [{ port: faults.oldEdge === true ? 8443 : 8444 }] }] } }),
  ],
  ["delete networkpolicy traefik-public", ({ c }) => void (c.publicRule = false)],
  ["apply ", ({ c, line }) => void (c.publicRule ||= line.includes("phase=open"))],
  ["get jobs -o json", () => json({ items: [] })],
  [
    "patch cronjob ",
    ({ c, args, name }) => {
      const { suspend } = (JSON.parse(args[args.indexOf("-p") + 1] ?? "") as { spec: { suspend: boolean } }).spec;
      c.paused = [...c.paused.filter((each) => each !== name), ...(suspend ? [name] : [])];
      return undefined;
    },
  ],
  ["create job ", ({ c, name }) => void c.jobs.push(name)],
  ["delete job ", ({ c, name }) => void (c.jobs = c.jobs.filter((each) => each !== name))],
  [
    "get job ",
    ({ c, faults, name, line }) => {
      if (!c.jobs.includes(name)) return false;
      if (faults.failing?.includes(name) === true) return line.includes("conditions") ? "Failed" : "";
      return "1";
    },
  ],
  ["logs job/last-list", ({ faults }) => faults.saved ?? `saved deletions ${LIST}`],
  ["logs job/restore-choose", ({ faults }) => faults.chosen ?? `set ${SET}\ndeletions ${LIST}`],
  ["wait ", ({ faults, line }) => (line.includes(`pvc/${faults.pending ?? "-"}`) ? false : undefined)],
  ["get cluster.postgresql", ({ name }) => `${name}-1`],
  ["exec deployment/api ", ({ faults }) => (faults.closed === true ? false : undefined)],
  ["exec ", psql],
  [
    "get pvc ",
    ({ c, faults, name, line }) => {
      const volume = c.claims[name];
      if (volume === undefined) return line.includes("--ignore-not-found") ? "" : false;
      if (line.includes("status.phase")) return `${volume} ${name === faults.pending ? "Pending" : "Bound"}`;
      if (line.includes("volumeName")) return volume;
      const spec = { accessModes: ["ReadWriteOnce"], storageClassName: "s", resources: {} };
      return json({ apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name }, spec });
    },
  ],
  [
    "delete pvc ",
    ({ c, name }) => void (c.claims = Object.fromEntries(Object.entries(c.claims).filter(([each]) => each !== name))),
  ],
  [
    "get pv ",
    ({ name }) =>
      json({ metadata: { name }, spec: { accessModes: [], storageClassName: "s", capacity: { storage: "1Gi" } } }),
  ],
  ["create -f -", makeAll],
  [
    "delete ",
    ({ c, line, input }) => {
      if (line.endsWith("-f -") && input.includes("kind: Job"))
        c.jobs = c.jobs.filter((each) => !each.startsWith("restore-"));
      return undefined;
    },
  ],
];

function psql({ c, faults, args }: Asked): Answer {
  const on = c.databases[(args[2] ?? "").replace(/-1$/, "")] ?? [];
  for (const [at, sql] of args.entries()) {
    if (args[at - 1] !== "-c" || sql === "postgres") continue;
    if (sql.includes("FROM pg_database")) return ["postgres", ...on].join("\n");
    if (sql.includes("__drizzle_migrations")) return faults.before === true ? "0" : "1";
    if (sql.includes("erasure_pending")) return faults.due ?? "0";
    if (sql.includes("auth.session")) return "0";
    const created = /CREATE DATABASE (\w+)/.exec(sql)?.[1];
    if (created !== undefined) {
      if (on.includes(created)) return false;
      on.push(created);
    }
    const [, from, to] = /ALTER DATABASE (\w+) RENAME TO (\w+)/.exec(sql) ?? [];
    if (from !== undefined && to !== undefined) {
      if (!on.includes(from) || on.includes(to)) return false;
      on.splice(on.indexOf(from), 1, to);
    }
  }
  return undefined;
}

function makeAll({ c, input }: Asked): Answer {
  if (input.trimStart().startsWith("{")) {
    const { metadata, spec } = JSON.parse(input) as { metadata: { name: string }; spec: { volumeName?: string } };
    if (metadata.name in c.claims) return false;
    c.claims[metadata.name] = spec.volumeName ?? `volume-of-${c.restore?.["name"] ?? ""}-${metadata.name}`;
    return undefined;
  }
  for (const [, kind = "", name = ""] of input.matchAll(/kind: (Job|NetworkPolicy)\nmetadata:\n {2}name: (\S+)/g)) {
    c.calls.push(`made ${kind} ${name}`);
    if (kind === "Job") c.jobs.push(name);
  }
  return undefined;
}

let cluster: Cluster;
let faultsNow: Faults = {};
/** The exit code and what is printed, for one command and what it was given to read. */
function answer(given: string[], input: string): [code: string, text: string] {
  const own = ["--kubeconfig", "--context", "-n"];
  const args = given.filter((each, at) => !own.includes(each) && !own.includes(given[at - 1] ?? ""));
  const line = args.join(" ").replace(/\s+/g, " ");
  if (line.includes("get namespace kube-system")) return ["0", "uid-ours"];
  cluster.calls.push(line);
  if (faultsNow.cutAt !== undefined && line.includes(faultsNow.cutAt)) return ["cut", ""];
  if (faultsNow.unreadable !== undefined && line.includes(faultsNow.unreadable)) return ["away", ""];
  const [, known] = KNOWN.find(([begins]) => line.startsWith(begins)) ?? [];
  const said = known?.({ c: cluster, faults: faultsNow, args, line, name: args[2] ?? "", input });
  return said === false ? ["1", ""] : ["0", said ?? ""];
}
const server = Bun.listen<{ heard: string }>({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    open: (socket) => void (socket.data = { heard: "" }),
    data(socket, bytes) {
      socket.data.heard += bytes.toString("latin1");
      // How many arguments, each of them, and what it reads: each ends with a NUL.
      const parts = socket.data.heard.split(NUL);
      const count = Number(parts[0]);
      if (parts.length < count + 3) return;
      const [code, text] = answer(parts.slice(1, count + 1), parts[count + 1] ?? "");
      socket.end(code + NUL + text + NUL);
    },
  },
});
afterAll(() => server.stop(true));

const SCHEMA =
  /unset\.sh\/schema: *"?([0-9]+)/.exec(
    readFileSync(join(root, "deploy/services/unset/kubernetes.yaml"), "utf8"),
  )?.[1] ?? "";

const made: string[] = [];
let repo = "";
const state = () => structuredClone(cluster);
const change = (by: (cluster: Cluster) => void) => by(cluster);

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
  cluster = {
    ...{
      restore: null,
      ids: { PG_DATABASE: "unset_7", LEXICONS: "newer" },
      lock: false,
      publicRule: true,
      jobs: [],
      paused: [],
      calls: [],
    },
    databases: { postgres: ["unset_7"], "plc-db": ["plc"], "ozone-db": ["ozone"] },
    claims: Object.fromEntries([...CLAIMS, "data-tap-0"].map((name) => [name, `first-${name}`])),
  };
});
afterAll(() => made.forEach((each) => rmSync(each, { recursive: true, force: true })));

async function restore(args: string[], faults: Faults = {}, env: Record<string, string> = {}) {
  faultsNow = faults;
  const child = Bun.spawn(["bash", join(repo, K3S, "restore.sh"), ...args], {
    env: {
      ...{ PATH: `${join(repo, "bin")}:${process.env["PATH"]}`, HOME: repo, KUBECONFIG: join(repo, "config") },
      ...{ FAKE_PORT: String(server.port), POLL_S: "0", ...env },
    },
    ...{ stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out, err };
}
/** As `start r1` leaves everything. It runs once for all tests that begin there. */
let switchedOnce: { cluster: Cluster; jobs: string } | undefined;
async function switched() {
  const jobs = () => join(repo, K3S, "local/restore.yaml");
  if (switchedOnce === undefined) {
    expect((await restore(["start", "r1"])).code).toBe(0);
    switchedOnce = { cluster: state(), jobs: readFileSync(jobs(), "utf8") };
  }
  cluster = structuredClone(switchedOnce.cluster);
  writeFileSync(jobs(), switchedOnce.jobs);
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
    await switched();
    expect(state().ids["LEXICONS"] ?? null).toBeNull();
  });

  test.each(["start r1", "start-lost r1", "back", "open"])(
    "reads nothing before it has the lock (%s)",
    async (command) => {
      await switched();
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
    await switched();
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
      await switched();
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
    await switched();
    const { code, err } = await restore(["back"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    untouched();
    expect(state().databases["plc-db"]?.toSorted()).toEqual(["plc", "plc_r1"]);
    expect(state().restore).toMatchObject({ step: "back" });
  });
});

describe("the backup", () => {
  const BACKUPS = [
    ...readFileSync(join(root, K3S, "app/backup.yaml"), "utf8").matchAll(
      /^kind: CronJob\nmetadata:\n {2}name: (\S+)$/gm,
    ),
  ]
    .map(([, name = ""]) => name)
    .toSorted();
  const paused = () => state().paused.toSorted();

  test("saves nothing from the first step until the site opens, the hourly list of deleted accounts included", async () => {
    expect(BACKUPS).toContain("backup-deletions");
    expect((await restore(["start", "r1"])).code).toBe(0);
    expect(paused()).toEqual(BACKUPS);
    expect(at("patch cronjob backup-deletions")).toBeLessThan(at("create job last-list"));
    // What is not fit to open starts nothing either.
    expect((await restore(["open"], { due: "1" })).code).not.toBe(0);
    expect(paused()).toEqual(BACKUPS);
    expect((await restore(["open"])).code).toBe(0);
    expect(paused()).toEqual([]);
  });

  test.each(["patch cronjob backup-rustfs", "patch cronjob backup-deletions", "create job last-list", "made"])(
    "stays paused when a start that broke off (%s) is started again",
    async (cutAt) => {
      const broken = cutAt === "made" ? { failing: ["restore-group-host"] } : { cutAt };
      expect((await restore(["start", "r1"], broken)).code).not.toBe(0);
      change((cluster) => (cluster.lock = false));
      expect((await restore(["start", "r2"])).code).toBe(0);
      expect(paused()).toEqual(BACKUPS);
      expect((await restore(["open"])).code).toBe(0);
      expect(paused()).toEqual([]);
    },
  );

  test("stays paused when the switch is run again", async () => {
    expect((await restore(["start", "r1"], { cutAt: "RENAME TO ozone" })).code).not.toBe(0);
    change((cluster) => (cluster.lock = false));
    expect(paused()).toEqual(BACKUPS);
    expect((await restore(["start", "r1"])).code).toBe(0);
    expect(paused()).toEqual(BACKUPS);
  });

  test.each(["delete networkpolicy traefik-public", "patch cronjob backup-pds", "RENAME TO ozone"])(
    "is paused on the way back too, wherever the start broke off (%s)",
    async (cutAt) => {
      expect((await restore(["start", "r1"], { cutAt })).code).not.toBe(0);
      change((cluster) => (cluster.lock = false));
      expect((await restore(["back"])).code).toBe(0);
      expect(paused()).toEqual(BACKUPS);
      expect((await restore(["open"])).code).toBe(0);
      expect(paused()).toEqual([]);
    },
  );

  test("is started whole by an open that broke off and is run again", async () => {
    await switched();
    expect((await restore(["open"], { cutAt: "patch cronjob backup-deletions" })).code).not.toBe(0);
    change((cluster) => (cluster.lock = false));
    expect(paused()).toContain("backup-deletions");
    expect((await restore(["open"])).code).toBe(0);
    expect(paused()).toEqual([]);
  });
});

describe("the schema of what was restored", () => {
  test("is kept under its new name as it is used, so deploy.sh refuses a release from before it", async () => {
    await switched();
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
      await switched();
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
    await switched();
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
    await switched();
    const { code, err } = await restore(["open"], faults);
    expect(code).not.toBe(0);
    expect(err).toContain(said);
    expect(state()).toMatchObject({ publicRule: false, lock: false, restore: { step: "switched" } });
  });

  test("opens last, and what was replaced is named", async () => {
    await switched();
    const { code, out } = await restore(["open"]);
    expect(code).toBe(0);
    expect(state()).toMatchObject({ publicRule: true, restore: null, lock: false });
    for (const each of ["unset_7", "plc_before_r1", "first-data-pds-0"]) expect(out).toContain(each);
    expect(at("create job restore-look")).toBeLessThan(at("phase=open"));
  });
});
