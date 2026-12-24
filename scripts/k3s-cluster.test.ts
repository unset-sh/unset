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
  *"kustomize "*) for last; do :; done; [[ $last == */edge ]] || sed -nE 's/.*newName: ([^,]*), digest: "(.*)" .*/image: \\1@\\2/p' "$last/kustomization.yaml" | tee -a "$FAKE_LOG"; [[ $last == */edge ]] || grep -E "PG_DATABASE|PLUGIN_PACKAGES|components" "$last/kustomization.yaml" >> "$FAKE_LOG"; [[ $last == */edge ]] || grep -hE "member-locks|plugin-source|unset.sh/schema|phase: app" "$last/../../../../services/unset/kubernetes.yaml" || true ;;
  *"get deployment/indexer"*"spec.replicas"*) printf %s "\${FAKE_INDEXERS:-2}" ;;
  *"get deployment/"*"spec.replicas"*) printf 2 ;;
  *"get deployment/api -o jsonpath"*TAP_URL*) printf %s "\${FAKE_API_READS:-}" ;;
  *"get deployment/api --ignore-not-found"*plugin-source*) [[ \${FAKE_PLUGINS:-} != unread ]] || exit 1; printf %s "\${FAKE_PLUGINS:-}" ;;
  *"get deployment/api --ignore-not-found"*"sh/schema"*) [[ \${FAKE_SCHEMA:-} != unread ]] || exit 1; printf %s "\${FAKE_SCHEMA:-}" ;;
  *"get deployment/api --ignore-not-found"*) [[ \${FAKE_LOCKS:-} != unread ]] || exit 1; printf %s "\${FAKE_LOCKS:-}" ;;
  # As kubectl: an absent object is an error, unless --ignore-not-found makes it an empty answer.
  *"get configmap $FAKE_UNREAD"*) echo "Unable to connect to the server" >&2; exit 1 ;;
  *"get configmap ids"*) if [[ -n \${FAKE_IDS:-} ]]; then echo "$FAKE_IDS"; elif [[ $* != *--ignore-not-found* ]]; then exit 1; fi ;;
  *"get nodes -o jsonpath"*) [[ \${FAKE_NODES:-} != unread ]] || exit 1; printf %s "\${FAKE_NODES-10.0.0.1}" ;;
  *"create -f builder/builder.yaml"*) mkdir "$FAKE_LOG.builder" 2>/dev/null ;;
  *"get pod builder"*) ;;
  *"delete pod builder"*) rmdir "$FAKE_LOG.builder" ;;
  *"exec -i builder"*) cat > /dev/null; sleep "\${FAKE_BUILD_S:-0}" ;;
  *"exec builder -- cat"*) printf '{"containerimage.digest":"sha256:%064d"}' "$(($(wc -l < "$FAKE_LOG")))" ;;
  *"apply --server-side"*) for last; do :; done; echo "applied: $(cat "$last")" >> "$FAKE_LOG"; exit "\${FAKE_APPLY:-1}" ;;
  *"create configmap deploy-lock"*) [[ -n \${FAKE_JOBS:-} ]] || exit "\${FAKE_LOCK:-1}" ;;
  # OpenFGA on the cluster until it is deleted, and an earlier API copy until it was seen FAKE_DRAIN times.
  *"get deployment/openfga"*) if [[ -n \${FAKE_OPENFGA:-} ]] && ! grep -q "delete deployment/openfga" "$FAKE_LOG"; then echo deployment.apps/openfga; fi ;;
  *"get pods -l app=api --field-selector"*) ;;
  *"get pods -l app=api"*)
    image=$(sed -n 's/^image: \\(.*unset.api@.*\\)/\\1/p' "$FAKE_LOG" | tail -1)
    if (($(grep -c "get pods -l app=api" "$FAKE_LOG") <= \${FAKE_DRAIN:-1})); then image=localhost:30500/unset/api@sha256:old; fi
    printf '{"items":[{"status":{"phase":"Running"},"spec":{"containers":[{"image":"%s","envFrom":[{"configMapRef":{"name":"api-old"}}]}]}},
      {"status":{"phase":"Failed"},"spec":{"containers":[{"image":"evicted"}]}}]}' "$image" ;;
  # The settings change to FAKE_MEANWHILE just before this run holds the lock, as by a deployment that ends then.
  *"get configmap api-old"*) if [[ -n \${FAKE_MEANWHILE:-} ]] && grep -q "create configmap deploy-lock" "$FAKE_LOG"; then echo "$FAKE_MEANWHILE"; else echo "$FAKE_SETTINGS"; fi ;;
  *"get namespace unset"*) if [[ -n \${FAKE_NAMESPACE:-} ]]; then echo namespace/unset; fi ;;
  # How the comparison ends (FAKE_COMPARED), and the numbers it waits for: FAKE_WAITING's words in turn, then the last again.
  *"get deployment/api -o json"*) echo '{"spec":{"template":{"metadata":{"labels":{"app":"api"}},"spec":{"topologySpreadConstraints":[],"containers":[{"name":"api","image":"i","args":["src/main.ts"],"livenessProbe":{},"env":[{"name":"X","value":"1"}]}]}}}}' ;;
  *"psql "*) n=$(grep -c "psql " "$FAKE_LOG"); set -- $FAKE_WAITING; ((n <= $#)) || n=$#; echo "\${!n}" | tr , ' ' ;;
  *"create -f -"*) echo "created: $(tr -d ' \n' )" >> "$FAKE_LOG" ;;
  *"get job authz-compare"*) if [[ $FAKE_COMPARED == '{"missing":{},"extra":{}}' ]]; then printf 1; elif [[ $FAKE_COMPARED != {* ]]; then printf Failed; fi ;;
  *"logs "*"job-name=authz-compare"*) echo "$FAKE_COMPARED" ;;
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
  "compare-openfga.sh",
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

test("a schema that earlier copies cannot run on: every running API is gone, and the schema kept, before the migration", async () => {
  const { code, out, err } = await deployBeside(LOCKS, undefined, undefined, { FAKE_SCHEMA: "" });
  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(out).toContain("Stopping the running API: its schemas");
  const order = [
    "delete deployment/api --ignore-not-found --cascade=foreground --wait",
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
const deploySh = () => join(repo, K3S, "deploy.sh");

test("deploy.sh changes nothing for a commit that still runs a plugin worker, whose secrets it no longer makes", async () => {
  alsoRuns("plugin-worker");
  release(git("rev-parse", "HEAD"), digests());
  const { code, err } = await run(script("deploy.sh"));
  expect(code).not.toBe(0);
  expect(err).toContain("runs plugin-worker");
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

describe("going back to a release with OpenFGA", () => {
  /** Takes the lock and gives it back as the one release with OpenFGA does, and says what it ran as in between. */
  const OWN_DEPLOY = `#!/usr/bin/env bash
set -euo pipefail
k() { kubectl -n unset "$@"; }
id() { echo "kept-$1"; }
locked=""
trap 'if [[ -n $locked ]]; then k delete configmap deploy-lock >/dev/null; fi' EXIT
k create configmap deploy-lock --from-literal=deploying="$1" >/dev/null || {
  echo "Another deployment runs" >&2
  exit 1
}
locked=yes
echo "      - PLUGIN_PACKAGES=$(id PLUGIN_PACKAGES)" >> "$FAKE_LOG"
k apply -f its-own
echo "its own deploy.sh: $1, $(cat "$(dirname "$0")/local/cluster" | head -1)"
`;
  /** Commits a release from before leases that sets `mode`, whose own deploy.sh says it ran, and has today's name `named` as the one to go back to. */
  const earlier = (mode: string, named?: string, ownDeploy = OWN_DEPLOY) => {
    const today = readFileSync(deploySh(), "utf8");
    const settings = join(repo, K3S, "app/api.env");
    const kept = readFileSync(settings, "utf8");
    writeFileSync(settings, `${kept}${mode}\n`);
    writeFileSync(deploySh(), ownDeploy);
    const api = readFileSync(join(repo, API), "utf8");
    writeFileSync(join(repo, API), withoutSchema(withoutApprovals(unmarked(api))));
    const commit_ = commit();
    writeFileSync(join(repo, API), api);
    writeFileSync(settings, kept);
    writeFileSync(deploySh(), today.replace(/^openfga_release=.*$/m, `openfga_release=${named ?? commit_}`));
    commit();
    release(commit_, digests());
    alsoRuns("openfga");
    return commit_;
  };

  test("is done by that release's own scripts, and leaves no checkout behind", async () => {
    const back = earlier("AUTHZ_MODE=postgres");
    const { code, out } = await run(script("deploy.sh", back), {
      FAKE_LOCKS: LOCKS,
      FAKE_LOCK: "0",
      FAKE_NAMESPACE: "yes",
    });
    // Those scripts would replace the API's copies one by one, beside ones whose locks they do not see. One lock is held
    // from before the running API is stopped until they are done, so nobody starts it again meanwhile.
    expect(changes().map((call) => / (?:create|delete|apply) .*/.exec(call)?.[0].split(" --")[0]?.trim())).toEqual([
      "create configmap deploy-lock",
      "delete deployment/api",
      "apply -f its-own",
      "delete configmap deploy-lock",
    ]);
    expect(out).toContain(`its own deploy.sh: ${back}, CONTEXT=ours`);
    // It asks nobody which plugin is approved, so it is given none to offer.
    expect(
      calls()
        .filter((call) => call.includes("PLUGIN_PACKAGES="))
        .at(-1)
        ?.trim(),
    ).toBe("- PLUGIN_PACKAGES=");
    expect(code).toBe(0);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
    expect(existsSync(join(repo, K3S, "local/cluster"))).toBe(true);
  });

  test("is refused once the database has a schema from after it, before anything stops", async () => {
    fromBefore();
    const { code, err } = await run(script("deploy.sh", earlier("AUTHZ_MODE=postgres")), {
      FAKE_LOCKS: LOCKS,
      FAKE_LOCK: "0",
      FAKE_NAMESPACE: "yes",
      FAKE_IDS: kept({ unset: SCHEMA }),
    });
    expect(code).not.toBe(0);
    expect(err).toContain(`Nothing was changed: the database has migration ${SCHEMA}`);
    expect(changes().map((call) => / (?:create|delete|apply) .*/.exec(call)?.[0].split(" --")[0]?.trim())).toEqual([
      "create configmap deploy-lock",
      "delete configmap deploy-lock",
    ]);
  });

  test("stops nothing while another deployment runs", async () => {
    const { code, err } = await run(script("deploy.sh", earlier("AUTHZ_MODE=postgres")), {
      FAKE_LOCKS: LOCKS,
      FAKE_LOCK: "1",
      FAKE_NAMESPACE: "yes",
    });
    expect(code).not.toBe(0);
    expect(err).toContain("Another deployment runs");
    expect(changes()).toHaveLength(1);
    expect(changes()[0]).toContain("create configmap deploy-lock");
  });

  test.each([
    ["takes its lock in another way", "k create configmap deploy-lock", "k create configmap other-lock"],
    ["lists its plugins in another way", "PLUGIN_PACKAGES=$(id PLUGIN_PACKAGES)", "PLUGIN_PACKAGES=$(cat packages)"],
  ])("stops nothing when that release %s", async (_how, known, unknown) => {
    const other = OWN_DEPLOY.replace(known, () => unknown);
    const { code, err } = await run(script("deploy.sh", earlier("AUTHZ_MODE=postgres", undefined, other)));
    expect(code).not.toBe(0);
    expect(err).toContain("in a way this one does not know");
    expect(changes()).toEqual([]);
  });

  test.each(["AUTHZ_MODE=openfga", "AUTHZ_MODE=compare", "", "AUTHZ_MODE=postgres\nAUTHZ_MODE=openfga"])(
    "is refused when it says %j",
    async (mode) => {
      const { code, err, out } = await run(script("deploy.sh", earlier(mode)));
      expect(code).not.toBe(0);
      expect(err).toContain("does not let Postgres decide");
      expect([out, ...changes()].join("")).toBe("");
    },
  );

  test("is refused while no release is named", async () => {
    const { code, err, out } = await run(script("deploy.sh", earlier("AUTHZ_MODE=postgres", "")));
    expect(code).not.toBe(0);
    expect(err).toContain("not named yet");
    expect([out, ...changes()].join("")).toBe("");
  });

  test("is refused for any other commit", async () => {
    const { code, err, out } = await run(script("deploy.sh", earlier("AUTHZ_MODE=postgres", "0".repeat(40))));
    expect(code).not.toBe(0);
    expect(err).toContain("the only such release to go back to is 0000");
    expect([out, ...changes()].join("")).toBe("");
  });
});

describe("comparing OpenFGA with Postgres before it leaves", () => {
  const EQUAL = '{"missing":{},"extra":{}}';
  const compare = (env: Record<string, string> = {}) =>
    run(script("compare-openfga.sh"), {
      FAKE_OPENFGA: "yes",
      FAKE_LOCK: "0",
      FAKE_COMPARED: EQUAL,
      FAKE_WAITING: "0,0,0",
      POLL_S: "0",
      ...env,
    });
  const order = (...what: RegExp[]) => what.map((each) => calls().findIndex((call) => each.test(call)));
  const startedAgain = () => {
    for (const each of ["api", "web", "indexer"])
      expect(calls().findLast((call) => call.includes(`scale deployment/${each} `))).toContain("--replicas=2");
    expect(calls().findLast((call) => call.includes("deploy-lock"))).toContain("delete configmap deploy-lock");
  };

  test("asks once nothing changes any more, with the API's own settings, and starts everything again", async () => {
    const { code, err, out } = await compare({ FAKE_WAITING: "3,0,0 1,0,0 0,0,0" });
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toContain("hold the same");
    const steps = order(
      /create configmap deploy-lock/,
      /scale deployment\/web .*=0/,
      /psql /,
      /scale deployment\/api .*=0/,
      /^created: /,
      /scale deployment\/api .*=2/,
    );
    expect(steps).not.toContain(-1);
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));
    const job = calls().find((call) => call.startsWith("created: ")) ?? "";
    expect(job).toContain('"args":["src/libs/openfga/compare-cli.ts"]');
    expect(job).toContain('"env":[{"name":"X","value":"1"}]');
    expect(job).not.toContain("livenessProbe");
    startedAgain();
  });

  test.each([
    ['{"missing":{"owner":1},"extra":{}}', "Do not switch"],
    ['{"missing":{},"extra":{"granted_storage_read":1}}', "Do not switch"],
    ['{"erasuresPending":1}', "Do not switch"],
    ["connection refused", "Could not compare"],
  ])("stops the switch when the comparison says %j", async (FAKE_COMPARED, says) => {
    const { code, err } = await compare({ FAKE_COMPARED });
    expect(code).not.toBe(0);
    expect(err).toContain(says);
    expect(err).toContain(FAKE_COMPARED);
    // One answer is enough: the site doesn't stay away while the Job tries again.
    expect(calls().findLast((call) => call.includes("job authz-compare"))).toContain("delete job authz-compare");
    startedAgain();
  });

  test("leaves the indexer away where the API reads in its place, and starts nothing where nobody does", async () => {
    expect((await compare({ FAKE_INDEXERS: "0", FAKE_API_READS: "TAP_URL" })).code).toBe(0);
    expect(calls().filter((call) => call.includes("scale deployment/indexer"))).not.toContainEqual(
      expect.not.stringContaining("--replicas=0"),
    );
    expect(calls().findLast((call) => call.includes("scale deployment/api"))).toContain("--replicas=2");
    rmSync(log);
    const { code, err } = await compare({ FAKE_INDEXERS: "0" });
    expect(code).not.toBe(0);
    expect(err).toContain("Nothing was changed: indexer does not run");
  });

  test("restarts the API once every deletion's second look is due, and never compares while one is pending", async () => {
    expect((await compare({ FAKE_WAITING: "0,2,1 0,2,2 0,0,0" })).code).toBe(0);
    expect(calls().filter((call) => call.includes("rollout restart deployment/api"))).toHaveLength(1);
    rmSync(log);
    const { code, err } = await compare({ FAKE_WAITING: "0,1,0", WAIT_S: "0" });
    expect(code).not.toBe(0);
    expect(err).toContain("still pending");
    expect(calls().some((call) => call.startsWith("created: "))).toBe(false);
    startedAgain();
  });

  test("changes nothing without OpenFGA, or while a deployment runs", async () => {
    expect((await compare({ FAKE_OPENFGA: "" })).err).toContain("no OpenFGA");
    expect(changes()).toEqual([]);
    expect((await compare({ FAKE_LOCK: "1" })).err).toContain("Another deployment runs");
    expect(calls().some((call) => / scale |delete configmap/.test(call))).toBe(false);
  });
});

describe("while OpenFGA is still on the cluster", () => {
  const old = (mode?: string) =>
    JSON.stringify({
      data: {
        OPENFGA_URL: "https://openfga:8080",
        ...(mode === undefined ? {} : { AUTHZ_MODE: mode }),
      },
    });
  const deploy = (env: Record<string, string>) => {
    mkdirSync(join(repo, "packages/lexicons/lexicons/sh/unset"), {
      recursive: true,
    });
    writeFileSync(join(repo, "packages/lexicons/lexicons/sh/unset/x.json"), "{}");
    git("add", "-A", "packages");
    const { named = "a".repeat(40), ...rest } = env;
    writeFileSync(
      deploySh(),
      readFileSync(deploySh(), "utf8").replace(/^openfga_release=.*$/m, `openfga_release=${named}`),
    );
    writeFileSync(join(repo, K3S, "secrets.sh"), '#!/usr/bin/env bash\necho "secrets.sh" >> "$FAKE_LOG"\n');
    release(commit(), digests());
    return run(script("deploy.sh"), {
      FAKE_OPENFGA: "yes",
      FAKE_SETTINGS: old("postgres"),
      FAKE_APPLY: "0",
      FAKE_LOCK: "0",
      FAKE_NAMESPACE: "yes",
      POLL_S: "0",
      ...rest,
    });
  };
  /** A refusal's only marks: the lock, taken and given back. */
  const lockOnly = () => changes().map((call) => / (create|delete) configmap deploy-lock/.exec(call)?.[1] ?? call);
  const at = (what: RegExp, from = 0) => calls().findIndex((call, index) => index >= from && what.test(call));

  test("its way to and from the API opens before the other rules close it, and closes after the last earlier copy", async () => {
    const { code, err } = await deploy({ FAKE_DRAIN: "4" });
    expect(err).toBe("");
    expect(code).toBe(0);
    const opened = at(/apply .*openfga-leaving\.yaml/);
    expect(opened).toBeGreaterThan(-1);
    expect(at(/secrets\.sh/)).toBeGreaterThan(opened);
    expect(at(/apply .*phase=config/)).toBeGreaterThan(opened);
    const rolled = at(/rollout status deployment\/api/);
    // Seen once before anything is applied, three more times with an earlier copy, and once without.
    expect(calls().filter((call) => call.includes("get pods -l app=api"))).toHaveLength(5);
    const gone = at(/delete deployment\/openfga/);
    expect(gone).toBeGreaterThan(rolled);
    expect(calls().findLastIndex((call) => call.includes("get pods -l app=api"))).toBeLessThan(gone);
    expect(at(/delete .*networkpolicy\/openfga-leaving-api networkpolicy\/openfga-leaving-postgres/)).toBeGreaterThan(
      gone,
    );
    expect(at(/secrets\.sh/, gone)).toBeGreaterThan(gone);
  });

  test("it stays, with its way open, when an earlier copy does not end", async () => {
    const { code, err } = await deploy({ FAKE_DRAIN: "1000" });
    expect(code).not.toBe(0);
    expect(err).toContain("OpenFGA stays");
    expect(changes().filter((call) => /delete .*openfga/.test(call))).toEqual([]);
  });

  test.each([undefined, "compare", "openfga"])("nothing changes while a copy runs with AUTHZ_MODE %s", async (mode) => {
    const { code, err } = await deploy({ FAKE_SETTINGS: old(mode) });
    expect(code).not.toBe(0);
    expect(err).toContain("does not let Postgres decide");
    expect(lockOnly()).toEqual(["create", "delete"]);
  });

  test("it looks at the copies only once no other deployment can change them", async () => {
    const { code, err } = await deploy({ FAKE_MEANWHILE: old("openfga") });
    expect(code).not.toBe(0);
    expect(err).toContain("does not let Postgres decide");
    expect(lockOnly()).toEqual(["create", "delete"]);
  });

  test("nothing changes while another deployment runs, whose lock stays", async () => {
    const { code, err } = await deploy({ FAKE_LOCK: "1" });
    expect(code).not.toBe(0);
    expect(err).toContain("Another deployment runs");
    expect(lockOnly()).toEqual(["create"]);
  });

  test.each(["", "7329f275", "main"])("nothing changes while the release to go back to is %j", async (named) => {
    const { code, err } = await deploy({ named });
    expect(code).not.toBe(0);
    expect(err).toContain("does not name the release to go back to");
    expect(lockOnly()).toEqual(["create", "delete"]);
  });

  test("a run after one that was cut off goes on, though the copies it finds know no OpenFGA", async () => {
    expect((await deploy({ FAKE_SETTINGS: '{"data":{"WEB_ORIGIN":"x"}}' })).code).toBe(0);
  });

  test("a cluster without it gets none of this", async () => {
    expect((await deploy({ FAKE_OPENFGA: "" })).code).toBe(0);
    expect(calls().some((call) => call.includes("openfga-leaving.yaml"))).toBe(false);
    expect(calls().some((call) => call.includes("get pods -l app=api"))).toBe(false);
  });

  test.each([
    ["yes", true],
    ["", false],
  ])(
    "the API's Secret has what an earlier copy reads as it starts only while it is there (%j)",
    async (there, kept) => {
      const value = btoa("made-up");
      const { code, err } = await run(script("secrets.sh"), {
        FAKE_OPENFGA: there,
        FAKE_APPLY: "0",
        FAKE_MATERIAL: JSON.stringify({
          data: { openfga_key: value, "outbound-cas.crt": value },
        }),
      });
      expect(err).toBe("");
      expect(code).toBe(0);
      const [api] = calls().filter((call) => call.includes("create secret generic api "));
      expect(api).toContain("edge-ca.crt");
      expect(api?.includes("openfga_key") && api.includes("outbound-cas.crt")).toBe(kept);
    },
  );
});
