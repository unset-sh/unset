// The K3s environment's scripts, run against a kubectl that only writes down what it was asked: they touch no cluster
// but the recorded one, and deploy only a complete release, with the manifests of its own commit.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const K3S = "deploy/environments/k3s-staging";
const API = "deploy/services/unset/kubernetes.yaml";
const MIGRATIONS = "packages/db/migrations";
/** The API's mark in this repository's manifest. */
const marked = (mark: string) =>
  new RegExp(`${mark}: "?([a-z0-9-]+)`).exec(readFileSync(join(root, API), "utf8"))?.[1] ?? "";
/** The migration this repository names as the last that an earlier API must not run on. */
const SCHEMA = marked("unset.sh/schema");
const made: string[] = [];
let repo = "";
let log = "";

// Answers as the cluster FAKE_UID names. A pod or lock that exists cannot be created again. It stops a deployment at
// the first thing applied, and writes down what that was; with FAKE_JOBS it lets one run to its end. FAKE_LOCKS,
// FAKE_SCHEMA and FAKE_PLUGINS are what the running API is marked with.
const KUBECTL = `#!/usr/bin/env bash
printf '%s \\n' "\${*//$'\\n'/ }" >> "$FAKE_LOG"
case "$*" in
  *"get namespace kube-system"*) printf %s "$FAKE_UID" ;;
  *"kustomize "*) for last; do :; done; [[ $last != */edge ]] || echo "unset.sh/phase: open"; [[ $last == */edge ]] || sed -nE 's/.*newName: ([^,]*), digest: "(.*)" .*/image: \\1@\\2/p' "$last/kustomization.yaml" | tee -a "$FAKE_LOG"; [[ $last == */edge ]] || grep -E "PG_DATABASE|PLUGIN_PACKAGES|components|suspend" "$last/kustomization.yaml" >> "$FAKE_LOG"; [[ $last == */edge ]] || grep -hE "member-locks|plugin-source|unset.sh/schema|phase: app" "$last/../../../../services/unset/kubernetes.yaml" || true ;;
  *"get deployment/"*"spec.replicas"*) printf 2 ;;
  *"get deployment/api --ignore-not-found"*plugin-source*) [[ \${FAKE_PLUGINS:-} != unread ]] || exit 1; printf %s "\${FAKE_PLUGINS:-}" ;;
  *"get deployment/api --ignore-not-found"*"sh/schema"*) [[ \${FAKE_SCHEMA:-} != unread ]] || exit 1; printf %s "\${FAKE_SCHEMA:-}" ;;
  *"get deployment/api --ignore-not-found"*) [[ \${FAKE_LOCKS:-} != unread ]] || exit 1; printf %s "\${FAKE_LOCKS:-}" ;;
  # As kubectl: an absent object is an error, unless --ignore-not-found makes it an empty answer.
  *"get configmap $FAKE_UNREAD"*) echo "Unable to connect to the server" >&2; exit 1 ;;
  *"get configmap restore"*) [[ -z \${FAKE_RESTORE:-} ]] || printf '{"data":{"step":"%s"}}' "$FAKE_RESTORE" ;;
  *"get configmap ids"*) if [[ -n \${FAKE_IDS:-} ]]; then echo "$FAKE_IDS"; elif [[ $* != *--ignore-not-found* ]]; then exit 1; fi ;;
  *"get nodes -o jsonpath"*) [[ \${FAKE_NODES:-} != unread ]] || exit 1; printf %s "\${FAKE_NODES-10.0.0.1}" ;;
  *"create -f builder/builder.yaml"*) mkdir "$FAKE_LOG.builder" 2>/dev/null ;;
  *"get pod builder"*) ;;
  *"delete pod builder"*) rmdir "$FAKE_LOG.builder" ;;
  *"exec -i builder"*) cat > /dev/null; sleep "\${FAKE_BUILD_S:-0}" ;;
  *"exec builder -- cat"*) printf '{"containerimage.digest":"sha256:%064d"}' "$(($(wc -l < "$FAKE_LOG")))" ;;
  *"apply --server-side"*) for last; do :; done; echo "applied: $(cat "$last")" >> "$FAKE_LOG"; exit "\${FAKE_APPLY:-1}" ;;
  *"create configmap deploy-lock"*) [[ -n \${FAKE_JOBS:-} ]] || exit "\${FAKE_LOCK:-1}" ;;
  *"get namespace unset"*) if [[ -n \${FAKE_NAMESPACE:-} ]]; then echo namespace/unset; fi ;;
  *"create -f -"*) echo "created: $(tr -d ' \n' )" >> "$FAKE_LOG" ;;
  *"get job "*) printf 1 ;;
  *"logs job/"*) echo "PDS_LEXICON_AUTHORITY_DID=did:plc:x"; printf '%064d\\n' 1 ;;
  *"get secret mail-relay "*) [[ \${FAKE_MAIL:-} != unread ]] || exit 1; printf %s "\${FAKE_MAIL:-}" ;;
  *"get secret mail "*) printf %s "\${FAKE_OUTSIDE:-}" ;;
  *"get secret material -o json"*) echo "\${FAKE_MATERIAL:-}" ;;
esac
`;

const git = (...args: string[]) => {
  const done = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
    {
      cwd: repo,
    },
  );
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  return done.stdout.toString().trim();
};
const commit = () => {
  git("add", "-A", "deploy");
  git("commit", "-qm", "x");
  return git("rev-parse", "HEAD");
};
const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
const digests = (from = 1) =>
  ["api", "web", "image-worker", "plugin-runner", "plugin-hello", "plc"].map(
    (name, at) => `${name}=sha256:${String(from + at).padStart(64, "0")}`,
  );
const release = (of: string, lines: string[]) => {
  mkdirSync(join(repo, K3S, "local/releases"), { recursive: true });
  writeFileSync(join(repo, K3S, "local/releases", of), `${[`UNSET_COMMIT=${of}`, ...lines].join("\n")}\n`);
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "k3s-"));
  made.push(repo);
  log = join(repo, "calls");
  cpSync(join(root, K3S), join(repo, K3S), { recursive: true, filter: (path) => !path.includes("/local") });
  cpSync(join(root, API), join(repo, API));
  mkdirSync(join(repo, "packages/lexicons/lexicons/sh/unset"), { recursive: true });
  writeFileSync(join(repo, "packages/lexicons/lexicons/sh/unset/x.json"), "{}");
  mkdirSync(join(repo, MIGRATIONS, `${SCHEMA}_x`), { recursive: true });
  writeFileSync(join(repo, MIGRATIONS, `${SCHEMA}_x/migration.sql`), "");
  mkdirSync(join(repo, "bin"));
  writeFileSync(join(repo, "bin/kubectl"), KUBECTL);
  // The registry's check opens connections; its answer is this test's to give.
  writeFileSync(
    join(repo, K3S, "exposure-test.sh"),
    readFileSync(join(root, K3S, "exposure-test.sh"), "utf8").replace(/^ {2}seen=.*$/m, "  seen=$FAKE_PORT"),
  );
  chmodSync(join(repo, "bin/kubectl"), 0o755);
  writeFileSync(join(repo, "config"), "");
  mkdirSync(join(repo, K3S, "local"));
  writeFileSync(join(repo, K3S, "local/cluster"), "CONTEXT=ours\nUID=uid-ours\n");
  git("init", "-q");
  git("add", "-A", "packages");
  commit();
});
afterAll(() => made.forEach((each) => rmSync(each, { recursive: true, force: true })));

async function run(command: string[], env: Record<string, string> = {}, cwd = repo) {
  const child = Bun.spawn(command, {
    cwd,
    env: {
      PATH: `${join(repo, "bin")}:${process.env["PATH"]}`,
      HOME: repo,
      FAKE_LOG: log,
      FAKE_UID: "uid-ours",
      FAKE_PORT: "refused",
      FAKE_UNREAD: "none",
      KUBECONFIG: join(repo, "config"),
      NODE_IP: "10.0.0.9",
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out, err };
}
const script = (name: string, ...args: string[]) => ["bash", join(repo, K3S, name), ...args];

const SCRIPTS = [
  "images.sh",
  "deploy.sh",
  "restore.sh",
  "secrets.sh",
  "network-test.sh",
  "public-egress-test.sh",
  "exposure-test.sh",
  "postgres-log-test.sh",
];
const smoke = () => {
  mkdirSync(join(repo, "apps/web/e2e"), { recursive: true });
  for (const each of ["k3s-staging", "no-js"])
    cpSync(join(root, "apps/web/e2e", each), join(repo, "apps/web/e2e", each), {
      recursive: true,
    });
  symlinkSync(join(root, "apps/web/node_modules"), join(repo, "apps/web/node_modules"));
  return [process.execPath, "--no-env-file", join(repo, "apps/web/e2e/k3s-staging/smoke.ts")];
};

test.each([...SCRIPTS, "smoke.ts"])("%s asks another cluster only who it is", async (name) => {
  const { code, err } = await run(name === "smoke.ts" ? smoke() : script(name), { FAKE_UID: "uid-other" });
  expect(err).toContain("another cluster");
  expect(code).not.toBe(0);
  expect(calls()).toHaveLength(1);
  expect(calls()[0]).toContain("get namespace kube-system");
});

test.each([...SCRIPTS, "smoke.ts"])("%s asks nothing without a config of its own", async (name) => {
  const command = name === "smoke.ts" ? smoke() : script(name);
  for (const KUBECONFIG of ["", join(repo, "absent"), `${repo}/config:${repo}/config`]) {
    expect((await run(command, { KUBECONFIG })).code, KUBECONFIG).not.toBe(0);
  }
  rmSync(join(repo, K3S, "local/cluster"));
  expect((await run(command)).err).toContain("no cluster is recorded");
  expect(calls()).toEqual([]);
});

test("a relative config is the caller's, and every call names it and the context", async () => {
  mkdirSync(join(repo, "elsewhere"));
  writeFileSync(join(repo, "elsewhere/mine"), "");
  const { code } = await run(script("images.sh"), { KUBECONFIG: "mine" }, join(repo, "elsewhere"));
  expect(code).toBe(0);
  expect(calls().length).toBeGreaterThan(10);
  // macOS gives the temporary folder a second name.
  for (const call of calls()) expect(call).toMatch(/^--kubeconfig \/\S*\/elsewhere\/mine --context ours /);
});

test("the smoke test goes to a node of the recorded cluster only", async () => {
  const { err } = await run(smoke());
  expect(err).toContain("NODE_IP is no node of this cluster");
  expect(calls()).toHaveLength(2);
});

test("a cluster is recorded once", async () => {
  expect((await run(script("cluster.sh", "pin", "other"))).err).toContain("already names a cluster");
  rmSync(join(repo, K3S, "local/cluster"));
  expect((await run(script("cluster.sh", "pin", "other"), { FAKE_UID: "uid-new" })).code).toBe(0);
  expect(readFileSync(join(repo, K3S, "local/cluster"), "utf8")).toBe("CONTEXT=other\nUID=uid-new\n");
});

test("of two builds at once, one builds and the other leaves its builder alone", async () => {
  const head = git("rev-parse", "HEAD");
  const both = await Promise.all([1, 2].map(() => run(script("images.sh"), { FAKE_BUILD_S: "2" })));
  expect(both.map(({ code }) => code).sort()).toEqual([0, 1]);
  expect(both.find(({ code }) => code === 1)?.err).toContain("Another build runs");
  expect(calls().filter((call) => call.includes("delete pod builder"))).toHaveLength(1);
  expect(
    readFileSync(join(repo, K3S, "local/releases", head), "utf8")
      .trim()
      .split("\n"),
  ).toHaveLength(7);
  // Built once: the next run finds the release.
  const before = calls().length;
  expect((await run(script("images.sh"))).out).toContain("has its release already");
  expect(calls()).toHaveLength(before + 1);
});

test("nothing is built while the registry answers the network", async () => {
  expect((await run(script("images.sh"), { FAKE_PORT: "open" })).err).toContain("must be closed to the network");
  expect(calls().some((call) => call.includes("builder.yaml"))).toBe(false);
});

test.each([
  { how: "cannot be read", nodes: "unread" },
  { how: "are none", nodes: "" },
])("the exposure check fails, and nothing is built, when the nodes' addresses $how", async ({ nodes }) => {
  for (const args of [[], ["registry"]])
    expect((await run(script("exposure-test.sh", ...args), { FAKE_NODES: nodes })).code).not.toBe(0);
  expect((await run(script("images.sh"), { FAKE_NODES: nodes })).code).not.toBe(0);
  expect(calls().some((call) => call.includes("builder.yaml"))).toBe(false);
});

test.each([
  ["no release", undefined],
  ["a missing digest", digests().slice(1)],
  ["an empty digest", ["api=", ...digests().slice(1)]],
  ["a short digest", ["api=sha256:12", ...digests().slice(1)]],
  [
    "one digest twice",
    [
      ...digests()
        .slice(1, 2)
        .map((line) => line.replace("web", "api")),
      ...digests().slice(1),
    ],
  ],
])("deploy.sh changes nothing with %s", async (_, lines) => {
  if (lines !== undefined) release(git("rev-parse", "HEAD"), lines);
  expect((await run(script("deploy.sh"))).err).toContain("has no complete release");
  expect(calls()).toHaveLength(1);
});

test("a rollback applies the earlier commit's own manifests and images", async () => {
  const namespace = join(repo, K3S, "app/namespace.yaml");
  writeFileSync(namespace, "earlier");
  const earlier = commit();
  release(earlier, digests(1));
  writeFileSync(namespace, "later");
  release(commit(), digests(7));
  writeFileSync(namespace, "never committed");
  await run(script("deploy.sh", earlier));
  expect(calls()).toContain("applied: earlier");
  expect(calls()).toContain(`image: localhost:30500/unset/api@sha256:${"1".padStart(64, "0")}`);
  await run(script("deploy.sh"));
  expect(calls().at(-1)).toBe("applied: later");
});

/** Makes `git archive` write its last padding, which `tar` does not wait for, a moment after the rest. */
function lateArchive() {
  const real = Bun.which("git") ?? "";
  writeFileSync(
    join(repo, "bin/git"),
    `#!/usr/bin/env bash
if [[ " $* " != *" archive "* ]]; then exec "${real}" "$@"; fi
"${real}" "$@" && sleep 0.3 && dd if=/dev/zero bs=1024 count=256 2> /dev/null
`,
    { mode: 0o755 },
  );
}

test("deploy.sh goes on when tar has all it needs before the archive is written to its end", async () => {
  lateArchive();
  expect(await deployBeside(LOCKS)).toMatchObject({ code: 0, err: "" });
  expect(at("-l unset.sh/phase=app ")).toBeGreaterThan(-1);
});

test("deploy.sh applies nothing of an archive that breaks off", async () => {
  writeFileSync(
    join(repo, "bin/tar"),
    '#!/usr/bin/env bash\nhead -c 100 > /dev/null; echo "tar: Truncated input" >&2; exit 1\n',
    { mode: 0o755 },
  );
  const { code, err } = await deployBeside(LOCKS);
  expect(code).not.toBe(0);
  expect(err).toContain("Truncated input");
  expect(calls().filter((call) => /apply|create|patch|delete/.test(call))).toEqual([]);
});

test("images.sh sends the builder a commit its tar has read to the end", async () => {
  const kubectl = join(repo, "bin/kubectl");
  // The builder's own command, on this machine, in a folder of this test and nowhere else.
  const here =
    'src=/var/lib/buildkit; own=${!#}; own=${own//$src/$FAKE_LOG.built}; [[ $own != *"$src"* ]] && bash -c "$own" || exit 1; sleep';
  writeFileSync(
    kubectl,
    readFileSync(kubectl, "utf8").replace("cat > /dev/null; sleep", () => here),
  );
  mkdirSync(`${log}.built`);
  lateArchive();
  expect(await run(script("images.sh"))).toMatchObject({ code: 0 });
  expect(existsSync(join(`${log}.built`, "src", API))).toBe(true);
});

test("a deployment that meets another's lock leaves what that one applies, and its lock, alone", async () => {
  release(git("rev-parse", "HEAD"), digests());
  const rendered = join(repo, K3S, "local/app.yaml");
  writeFileSync(rendered, "the other deployment's");
  expect((await run(script("deploy.sh"), { FAKE_APPLY: "0" })).err).toContain("Another deployment runs");
  expect(readFileSync(rendered, "utf8")).toBe("the other deployment's");
  expect(calls().some((call) => call.includes("delete configmap deploy-lock"))).toBe(false);
});

test("deploy.sh takes the database and the plugin package the cluster names, and the first ones only when it names none", async () => {
  release(git("rev-parse", "HEAD"), digests());
  const ids = JSON.stringify({
    data: { PG_DATABASE: "unset_2", PLUGIN_PACKAGES: "package" },
  });
  await run(script("deploy.sh"), { FAKE_IDS: ids });
  expect(calls().join("\n")).toMatch(/PLUGIN_PACKAGES=package\n[^]*PG_DATABASE=unset_2/);
  rmSync(log);
  await run(script("deploy.sh"));
  expect(calls().join("\n")).not.toContain("PG_DATABASE=");
  expect(calls().some((call) => call.startsWith("applied: "))).toBe(true);
});

/**
 * Deploys the API as this repository marks it, or as `mark` makes it, beside a running one whose locks are marked `live`
 * and whose plugins `plugins`; its schema is the same unless `env` says otherwise.
 */
async function deployBeside(
  live: string,
  mark = (manifest: string) => manifest,
  plugins = marked("plugin-source"),
  env: Record<string, string> = {},
) {
  writeFileSync(join(repo, K3S, "secrets.sh"), '#!/usr/bin/env bash\necho "secrets.sh" >> "$FAKE_LOG"\n');
  chmodSync(join(repo, K3S, "secrets.sh"), 0o755);
  writeFileSync(join(repo, API), mark(readFileSync(join(root, API), "utf8")));
  release(commit(), digests());
  return run(script("deploy.sh"), {
    FAKE_APPLY: "0",
    FAKE_JOBS: "1",
    FAKE_LOCKS: live,
    FAKE_SCHEMA: SCHEMA,
    FAKE_PLUGINS: plugins,
    ...env,
  });
}
const at = (words: string) => calls().findIndex((call) => call.includes(words));
const unmarked = (manifest: string) => manifest.replace(/^.*member-locks: .*\n/m, "");
const narrowKeys = (manifest: string) => manifest.replace(/member-locks: [a-z-]+/, "member-locks: leases-page-look");
const withoutApprovals = (manifest: string) => manifest.replace(/^.*plugin-source: .*\n/m, "");
const withoutSchema = (manifest: string) => manifest.replace(/^.*unset\.sh\/schema: .*\n/m, "");
/** How this repository marks its locks. */
const LOCKS = marked("member-locks");

test.each([
  { how: "a release that takes leases, over one from before them", live: "", mark: undefined },
  {
    how: "a release that numbers its locks another way",
    live: "leases-page-look-inbox-choices-notice-events",
    mark: undefined,
  },
  { how: "a release that saves a member's look in their page", live: "leases-wide-keys", mark: undefined },
  {
    how: "a release that lists the inbox by the choices in Postgres",
    live: "leases-wide-keys-page-look",
    mark: undefined,
  },
  { how: "a release that tells of an event once", live: "leases-wide-keys-page-look-inbox-choices", mark: undefined },
  {
    how: "a release that installs plugins under leases",
    live: "leases-wide-keys-page-look-inbox-choices-notice-events",
    mark: undefined,
  },
  {
    how: "a release whose sign-ins take leases",
    live: "leases-wide-keys-page-look-inbox-choices-notice-events-plugin-leases",
    mark: undefined,
  },
  {
    how: "a release that counts a session's hour and what a stopped deletion takes",
    live: "leases-wide-keys-page-look-inbox-choices-notice-events-plugin-leases-sign-in-leases",
    mark: undefined,
  },
  {
    how: "a rollback to one from before them",
    live: LOCKS,
    mark: unmarked,
  },
  {
    how: "a rollback to one with the older numbers",
    live: LOCKS,
    mark: narrowKeys,
  },
])("deploy.sh stops every running API before it starts $how", async ({ live, mark }) => {
  const { code, out, err } = await deployBeside(live, mark);
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(out).toContain("Stopping the running API");
  const order = [
    "delete job migrate",
    "delete deployment/api --ignore-not-found --cascade=foreground --wait",
    "-l unset.sh/phase=app ",
    "rollout status deployment/api",
  ].map(at);
  expect(order).not.toContain(-1);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
});

/** What the cluster kept: `applied` is the last such migration of each database. */
const kept = (applied: Record<string, string>, database?: string) =>
  JSON.stringify({
    data: {
      ...Object.fromEntries(Object.entries(applied).map(([name, schema]) => [`SCHEMA.${name}`, schema])),
      ...(database === undefined ? {} : { PG_DATABASE: database }),
    },
  });

test("the schema the manifest names is one of this repository's migrations", () => {
  expect(SCHEMA).toMatch(/^[0-9]{14}$/);
  expect(readdirSync(join(root, MIGRATIONS)).filter((name) => name.startsWith(`${SCHEMA}_`))).toHaveLength(1);
});

test("a schema that earlier copies cannot run on: every running API and indexer is gone, and the schema kept, before the migration", async () => {
  const { code, out, err } = await deployBeside(LOCKS, undefined, undefined, { FAKE_SCHEMA: "" });
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(out).toContain("Stopping the running API: its schemas");
  const order = [
    "delete deployment/api --ignore-not-found --cascade=foreground --wait",
    "delete deployment/indexer --ignore-not-found --cascade=foreground --wait",
    `"SCHEMA.unset": "${SCHEMA}"`,
    "delete job migrate",
    "-l unset.sh/phase=app ",
  ].map(at);
  expect(order).not.toContain(-1);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
});

/** Makes the next commit one from before the migration. */
const fromBefore = () => git("rm", "-rq", MIGRATIONS);

test.each([
  { which: "the first", ids: kept({ unset: SCHEMA }) },
  { which: "a later", ids: kept({ next: SCHEMA }, "next") },
])(
  "a rollback to a release from before the schema of $which database in use is refused, and nothing stops",
  async ({ ids }) => {
    fromBefore();
    const { code, err } = await deployBeside(LOCKS, withoutSchema, undefined, { FAKE_IDS: ids, FAKE_NAMESPACE: "yes" });
    expect(code).not.toBe(0);
    expect(err).toContain(`Nothing was changed: the database has migration ${SCHEMA}`);
    expect([at("delete deployment/api"), at("applied:"), at("delete job")]).toEqual([-1, -1, -1]);
    // Another deployment may start.
    expect(at("delete configmap deploy-lock")).not.toBe(-1);
  },
);

test("a rollback to a release that lets any sign-in go on with a deletion that has begun is refused, and nothing stops", async () => {
  // It has every migration that kept a release out before, and not the one of the deletions.
  git("mv", join(MIGRATIONS, `${SCHEMA}_x`), join(MIGRATIONS, "20261223175205_x"));
  const { code, err } = await deployBeside(LOCKS, undefined, undefined, {
    FAKE_IDS: kept({ unset: SCHEMA }),
    FAKE_NAMESPACE: "yes",
  });
  expect(code).not.toBe(0);
  expect(err).toContain(`Nothing was changed: the database has migration ${SCHEMA}`);
  expect([at("delete deployment/api"), at("applied:"), at("delete job")]).toEqual([-1, -1, -1]);
});

test.each([
  { where: "a database that has never had the schema", ids: kept({ unset: SCHEMA }, "next") },
  { where: "a cluster that kept none", ids: kept({}) },
])("such a release still goes on $where", async ({ ids }) => {
  fromBefore();
  const { code, err } = await deployBeside(LOCKS, withoutSchema, undefined, { FAKE_IDS: ids, FAKE_SCHEMA: "" });
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(at("delete job migrate")).not.toBe(-1);
});

test("a release that has the schema goes over it", async () => {
  const { code, err } = await deployBeside(LOCKS, undefined, undefined, { FAKE_IDS: kept({ unset: SCHEMA }) });
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(at("delete deployment/api")).toBe(-1);
});

test("deploy.sh migrates nothing when it cannot read which schema the running API has", async () => {
  const { code, err } = await deployBeside(LOCKS, undefined, undefined, { FAKE_SCHEMA: "unread" });
  expect(code).not.toBe(0);
  expect(err).toContain("Could not read which schemas");
  expect([at("delete deployment/api"), at("delete job migrate")]).toEqual([-1, -1]);
});

test("deploy.sh replaces the API's copies one after the other when both take the same locks", async () => {
  expect(await deployBeside(LOCKS)).toMatchObject({
    code: 0,
    err: "",
  });
  expect(at("delete deployment/api")).toBe(-1);
  expect(at("-l unset.sh/phase=app ")).toBeGreaterThan(-1);
});

test.each([
  {
    how: "a release that asks for approvals, over one from before them",
    plugins: "",
    mark: undefined,
    offered: "package",
  },
  { how: "a rollback to one from before them", plugins: undefined, mark: withoutApprovals, offered: "" },
])(
  "$how: every running API is gone before anything it reads is changed, and only what is approved is offered",
  async ({ plugins, mark, offered }) => {
    const ids = JSON.stringify({ data: { PLUGIN_PACKAGES: "package" } });
    const { code, out, err } = await deployBeside(LOCKS, mark, plugins, { FAKE_IDS: ids });
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toContain("Stopping the running API: its plugins");
    const order = [
      "create configmap deploy-lock",
      "delete deployment/api --ignore-not-found --cascade=foreground --wait",
      "secrets.sh",
      "-l unset.sh/phase=config ",
      "-l unset.sh/phase=app ",
    ].map(at);
    expect(order).not.toContain(-1);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    const lists = calls().flatMap((call) => /PLUGIN_PACKAGES=(.*)/.exec(call)?.slice(1) ?? []);
    expect(new Set(lists)).toEqual(new Set([offered]));
  },
);

test("deploy.sh changes nothing but the lock when it cannot read which plugins the running API offers", async () => {
  const { code, err } = await deployBeside(LOCKS, undefined, "unread");
  expect(code).not.toBe(0);
  expect(err).toContain("Could not read which plugins");
  expect([at("delete deployment/api"), at("secrets.sh"), at("-l unset.sh/phase=")]).toEqual([-1, -1, -1]);
});

test("deploy.sh starts no new API when it cannot read what the running one takes", async () => {
  const { code, err } = await deployBeside("unread");
  expect(code).not.toBe(0);
  expect(err).toContain("Could not read which locks");
  expect([at("delete deployment/api"), at("-l unset.sh/phase=app ")]).toEqual([-1, -1]);
});

test("deploy.sh changes nothing when it cannot read ids", async () => {
  release(git("rev-parse", "HEAD"), digests());
  const { code, err } = await run(script("deploy.sh"), { FAKE_UNREAD: "ids" });
  expect(code).not.toBe(0);
  expect(err).toContain("Could not read ids");
  expect(calls().filter((call) => /apply|create|patch|delete/.test(call))).toEqual([]);
});

test.each([
  ["42704 23505", "", 0, "ok      postgres"],
  ["42704 42501 42P01 42P01", "", 1, "UNCLEAR postgres: it refused 42704 42501 42P01 42P01"],
  ["", "", 1, "UNCLEAR postgres: it refused nothing"],
  // The connection breaks after the first lines, so what is missing says nothing.
  ["42704 23505", "logs db-1", 1, "UNCLEAR postgres: its log could not be read"],
  ["42704 23505", "logs deployment/cnpg", 1, "UNCLEAR operator: its log could not be read"],
])("postgres-log-test.sh passes only on expected refusals and whole logs: %p, broken %p", async (...row) => {
  const [refused, broken, code, says] = row;
  writeFileSync(join(repo, "bin/sleep"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(
    join(repo, "bin/kubectl"),
    `#!/usr/bin/env bash
case "$*" in
  *"get namespace kube-system"*) printf %s "$FAKE_UID" ;;
  *"get cluster"*) printf db-1 ;;
  *" exec "*) grep -o "control-made-up-[0-9]*" > "$FAKE_LOG"; for each in $FAKE_REFUSED; do echo "ERROR:  $each" >&2; done ;;
  *"logs db-1"*) cat "$FAKE_LOG" ;;
esac
[[ -z $FAKE_BROKEN || $* != *"$FAKE_BROKEN"* ]]
`,
  );
  const done = await run(script("postgres-log-test.sh"), { FAKE_REFUSED: refused, FAKE_BROKEN: broken });
  expect(done.out).toContain(says);
  expect(done.code).toBe(code);
});

test("cluster.sh runs a command by hand on the recorded cluster only", async () => {
  const command = script("cluster.sh", "kubectl", "-n", "unset", "get", "pods");
  expect((await run(command, { FAKE_UID: "uid-other" })).code).not.toBe(0);
  expect(calls()).toHaveLength(1);
  expect((await run(command)).code).toBe(0);
  expect(calls().at(-1)).toMatch(/ --context ours -n unset get pods *$/);
});

test("deploy.sh applies nothing when the manifests name an image the release does not", async () => {
  const kubectl = join(repo, "bin/kubectl");
  writeFileSync(kubectl, readFileSync(kubectl, "utf8").replace("image: \\1@\\2", "image: \\1:latest"));
  release(git("rev-parse", "HEAD"), digests());
  expect((await run(script("deploy.sh"))).err).toContain("Not named by digest");
  expect(calls().some((call) => call.includes("apply"))).toBe(false);
});

/** Makes every manifest rendered from now on name `gone` too. */
function alsoRuns(gone: string) {
  const kubectl = join(repo, "bin/kubectl");
  writeFileSync(
    kubectl,
    readFileSync(kubectl, "utf8").replace('*"kustomize "*)', () => `*"kustomize "*) echo "  name: ${gone}";`),
  );
}
const changes = () => calls().filter((call) => / (apply|create|patch|delete|label) /.test(call));

test.each(["plugin-worker", "openfga"])("deploy.sh changes nothing for a commit that still runs %s", async (gone) => {
  alsoRuns(gone);
  release(git("rev-parse", "HEAD"), digests());
  const { code, err } = await run(script("deploy.sh"));
  expect(code).not.toBe(0);
  expect(err).toContain(`runs ${gone}`);
  expect(changes()).toEqual([]);
});

describe("search", () => {
  const PARTS = "deployment/searxng deployment/smokescreen";

  test("is waited for in a release that has it", async () => {
    alsoRuns("searxng");
    expect((await deployBeside(LOCKS)).code).toBe(0);
    for (const each of PARTS.split(" ")) expect(at(`rollout status ${each} `), each).toBeGreaterThan(at("phase=app "));
    expect(at("delete deployment/searxng")).toBe(-1);
  });

  test("and its way to the internet are gone before a release without it starts", async () => {
    expect((await deployBeside(LOCKS)).code).toBe(0);
    for (const gone of [`delete ${PARTS} `, "networkpolicy/searxng networkpolicy/smokescreen "]) {
      expect(at(gone), gone).toBeGreaterThan(-1);
      expect(at(gone), gone).toBeLessThan(at("phase=config "));
    }
    expect(at("rollout status deployment/searxng")).toBe(-1);
  });
});

describe("mail to the outside", () => {
  const RULE = "delete networkpolicy/mailpit-outside";
  const ON = "components: [../../mail]";

  test("is off, and its network rule gone, while nobody gave a provider", async () => {
    expect((await deployBeside(LOCKS)).code).toBe(0);
    expect(at(ON)).toBe(-1);
    expect(at(RULE)).toBeGreaterThan(-1);
    expect(at(RULE)).toBeLessThan(at("phase=config "));
  });

  test("is part of what is applied once its Secret is there", async () => {
    alsoRuns("mailpit-outside");
    expect((await deployBeside(LOCKS, undefined, undefined, { FAKE_MAIL: "secret/mail-relay" })).code).toBe(0);
    expect(at(ON)).toBeGreaterThan(-1);
    expect(at(RULE)).toBe(-1);
  });

  test("stops a deployment that cannot tell whether it is on", async () => {
    const { code, err } = await deployBeside(LOCKS, undefined, undefined, { FAKE_MAIL: "unread" });
    expect(code).not.toBe(0);
    expect(err).toContain("Could not read whether mail goes out");
    expect(changes()).toEqual([]);
  });

  const outside = (values: Record<string, string>) =>
    JSON.stringify({ data: Object.fromEntries(Object.entries(values).map(([name, value]) => [name, btoa(value)])) });
  const values = { url: "smtps://u:p@smtp.example.org", from: "s@example.org", recipients: "one@example.org\n" };
  const material = { FAKE_MATERIAL: '{"data":{}}', FAKE_APPLY: "0" };

  test("secrets.sh gives Mailpit what it needs from the operator's three values", async () => {
    const { code, out, err } = await run(script("secrets.sh"), { ...material, FAKE_OUTSIDE: outside(values) });
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(at("create secret generic mail-relay -n unset --from-file=relay.json=")).toBeGreaterThan(-1);
    expect(at("delete secret mail-relay")).toBe(-1);
    expect(out).not.toContain("example.org");
  });

  test("secrets.sh stops at a list it cannot take, and takes Mailpit's settings away when the values are gone", async () => {
    const wrong = await run(script("secrets.sh"), {
      ...material,
      FAKE_OUTSIDE: outside({ ...values, recipients: "" }),
    });
    expect(wrong.code).not.toBe(0);
    expect(wrong.err).toContain("recipients: ");
    expect(at("create secret generic mail-relay")).toBe(-1);
    expect((await run(script("secrets.sh"), material)).code).toBe(0);
    expect(at("delete secret mail-relay --ignore-not-found")).toBeGreaterThan(-1);
  });
});

describe("while a restore is under way", () => {
  const deploy = (env: Record<string, string>) => {
    writeFileSync(join(repo, K3S, "secrets.sh"), "#!/usr/bin/env bash\n");
    release(commit(), digests());
    return run(script("deploy.sh"), { FAKE_APPLY: "0", FAKE_LOCK: "0", FAKE_NAMESPACE: "yes", POLL_S: "0", ...env });
  };
  const applied = () => calls().filter((call) => call.includes("apply --server-side") && call.includes("phase="));

  test.each(["loading", "switching", "going-back", "opening", "?"])("nothing starts at %j", async (step) => {
    const { code, err } = await deploy({ FAKE_RESTORE: step });
    expect(code).not.toBe(0);
    expect(err).toContain("a restore is under way");
    expect(applied()).toEqual([]);
    // Asked under the lock, since a restore could begin just before that.
    expect(at("get configmap restore")).toBeGreaterThan(at("create configmap deploy-lock"));
  });

  test.each(["switched", "back"])("at %j everything starts but the way in", async (step) => {
    expect((await deploy({ FAKE_RESTORE: step })).err).not.toContain("a restore is under way");
    expect(applied().length).toBeGreaterThan(0);
    expect(applied().filter((call) => call.includes("phase=open"))).toEqual([]);
  });

  // restore.sh paused them by a patch. An apply that leaves the field out can start them all the same, and one that says
  // `false` is refused: https://kubernetes.io/docs/reference/using-api/server-side-apply/#conflicts
  test.each(["switched", "back"])("at %j what is applied keeps every backup paused", async (step) => {
    expect((await deploy({ FAKE_RESTORE: step })).code).toBe(0);
    const said = calls()
      .slice(0, at("phase=app "))
      .filter((call) => call.includes("suspend"));
    expect(said.at(-1)).toContain("name: backup-.* }");
    expect(said.at(-1)).toContain("suspend: true");
  });

  test("and without one no commit pauses a backup, nor does it start one that a person paused", async () => {
    expect((await deploy({})).code).toBe(0);
    const said = calls().filter((call) => call.includes("suspend"));
    expect(said.at(-1)).toContain("suspend: null");
    expect(said.filter((call) => !call.includes("suspend: null"))).toEqual([]);
  });

  test("nor while another deployment runs, whose lock stays", async () => {
    const { code, err } = await deploy({ FAKE_LOCK: "1" });
    expect(code).not.toBe(0);
    expect(err).toContain("Another deployment runs");
    expect(applied()).toEqual([]);
    expect(at("delete configmap deploy-lock")).toBe(-1);
  });

  test("nor when that cannot be read", async () => {
    expect((await deploy({ FAKE_UNREAD: "restore" })).code).not.toBe(0);
    expect(applied()).toEqual([]);
  });
});
