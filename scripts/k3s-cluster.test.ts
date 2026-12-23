// The K3s environment's scripts, run against a kubectl that only writes down what it was asked: they touch no cluster
// but the recorded one, and deploy only a complete release, with the manifests of its own commit.
import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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
const made: string[] = [];
let repo = "";
let log = "";

// Answers as the cluster FAKE_UID names. A pod or lock that exists cannot be created again. It stops a deployment at
// the first thing applied, and writes down what that was; with FAKE_JOBS it lets one run to its end. FAKE_LOCKS is what
// the running API is marked with.
const KUBECTL = `#!/usr/bin/env bash
echo "$*" | tr '\\n' ' ' >> "$FAKE_LOG"; echo >> "$FAKE_LOG"
case "$*" in
  *"get namespace kube-system"*) printf %s "$FAKE_UID" ;;
  *"kustomize "*) for last; do :; done; [[ $last == */edge ]] || sed -nE 's/.*newName: ([^,]*), digest: "(.*)" .*/image: \\1@\\2/p' "$last/kustomization.yaml" | tee -a "$FAKE_LOG"; [[ $last == */edge ]] || grep -E "PG_DATABASE|OPENFGA_STORE_ID" "$last/kustomization.yaml" >> "$FAKE_LOG"; [[ $last == */edge ]] || grep -hE "member-locks|phase: app" "$last/../../../../services/unset/kubernetes.yaml" || true ;;
  *"get deployment/api "*) [[ \${FAKE_LOCKS:-} != unread ]] || exit 1; printf %s "\${FAKE_LOCKS:-}" ;;
  *"get job "*) printf 1 ;;
  *"logs job/"*) printf 'PDS_LEXICON_AUTHORITY_DID=did:plc:x\n%064d\n' 0 ;;
  # As kubectl: an absent object is an error, unless --ignore-not-found makes it an empty answer.
  *"get configmap $FAKE_UNREAD"*) echo "Unable to connect to the server" >&2; exit 1 ;;
  *"get configmap ids"*) if [[ -n \${FAKE_IDS:-} ]]; then echo "$FAKE_IDS"; elif [[ $* != *--ignore-not-found* ]]; then exit 1; fi ;;
  *"get nodes -o jsonpath"*) printf 10.0.0.1 ;;
  *"create -f builder/builder.yaml"*) mkdir "$FAKE_LOG.builder" 2>/dev/null ;;
  *"get pod builder"*) ;;
  *"delete pod builder"*) rmdir "$FAKE_LOG.builder" ;;
  *"exec -i builder"*) cat > /dev/null; sleep "\${FAKE_BUILD_S:-0}" ;;
  *"exec builder -- cat"*) printf '{"containerimage.digest":"sha256:%064d"}' "$(($(wc -l < "$FAKE_LOG")))" ;;
  *"apply --server-side"*) for last; do :; done; echo "applied: $(cat "$last")" >> "$FAKE_LOG"; exit "\${FAKE_APPLY:-1}" ;;
  *"create configmap deploy-lock"*) [[ -n \${FAKE_JOBS:-} ]] || exit 1 ;;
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

const SCRIPTS = ["images.sh", "deploy.sh", "secrets.sh", "network-test.sh", "exposure-test.sh", "postgres-log-test.sh"];
const smoke = () => {
  mkdirSync(join(repo, "apps/web/e2e"), { recursive: true });
  for (const each of ["k3s-staging", "no-js"])
    cpSync(join(root, "apps/web/e2e", each), join(repo, "apps/web/e2e", each), { recursive: true });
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

test("deploy.sh takes the database and the OpenFGA store the cluster names, and the first ones only when it names none", async () => {
  release(git("rev-parse", "HEAD"), digests());
  const ids = JSON.stringify({ data: { PG_DATABASE: "unset_2", OPENFGA_STORE_ID: "store" } });
  await run(script("deploy.sh"), { FAKE_IDS: ids });
  expect(calls().join("\n")).toMatch(/OPENFGA_STORE_ID=store\n[^]*PG_DATABASE=unset_2/);
  rmSync(log);
  await run(script("deploy.sh"));
  expect(calls().join("\n")).not.toContain("PG_DATABASE=");
  expect(calls().some((call) => call.startsWith("applied: "))).toBe(true);
});

/** Deploys the API as this repository marks it, or as `mark` makes it, beside a running one marked `live`. */
async function deployBeside(live: string, mark = (manifest: string) => manifest) {
  writeFileSync(join(repo, K3S, "secrets.sh"), "");
  chmodSync(join(repo, K3S, "secrets.sh"), 0o755);
  writeFileSync(join(repo, API), mark(readFileSync(join(root, API), "utf8")));
  release(commit(), digests());
  return run(script("deploy.sh"), { FAKE_APPLY: "0", FAKE_JOBS: "1", FAKE_LOCKS: live });
}
const at = (words: string) => calls().findIndex((call) => call.includes(words));
const unmarked = (manifest: string) => manifest.replace(/^.*member-locks: .*\n/m, "");

test.each([
  { how: "a release that takes leases, over one from before them", live: "", mark: undefined },
  { how: "a rollback to one from before them", live: "leases", mark: unmarked },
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

test("deploy.sh replaces the API's copies one after the other when both take the same locks", async () => {
  expect(await deployBeside("leases")).toMatchObject({ code: 0, err: "" });
  expect(at("delete deployment/api")).toBe(-1);
  expect(at("-l unset.sh/phase=app ")).toBeGreaterThan(-1);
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

test("deploy.sh changes nothing for a commit that still runs a plugin worker, whose keys it no longer makes", async () => {
  const kubectl = join(repo, "bin/kubectl");
  const rendered = '*"kustomize "*) echo "  name: plugin-worker";';
  writeFileSync(
    kubectl,
    readFileSync(kubectl, "utf8").replace('*"kustomize "*)', () => rendered),
  );
  release(git("rev-parse", "HEAD"), digests());
  const { code, err } = await run(script("deploy.sh"));
  expect(code).not.toBe(0);
  expect(err).toContain("runs a plugin worker");
  expect(calls().filter((call) => / (apply|create|patch|delete) /.test(call))).toEqual([]);
});
