// The K3s environment's manifests (deploy/environments/k3s-staging) keep Compose's hardening and networks. They are
// read as files, because CI has no kubectl to render them; the app namespace's `restricted` policy and network-test.sh
// check the running pods.
import { expect, test } from "bun:test";
import { Glob, YAML } from "bun";

const root = new URL("..", import.meta.url).pathname;
type Rule = { ports?: { port: number }[]; to?: object[]; from?: object[] };
type Container = { image: string; resources?: { limits?: object }; env?: { name: string; value?: string }[] };
type Pod = {
  hostUsers?: boolean;
  securityContext?: { runAsUser?: number };
  initContainers?: (Container & { name: string; securityContext?: object })[];
  containers: Container[];
};
type Manifest = {
  kind: string;
  metadata: { name: string };
  spec: { replicas?: number; ingress?: Rule[]; egress?: Rule[]; template?: { spec: Pod } };
};
const read = async (path: string) =>
  [YAML.parse(await Bun.file(root + path).text()) as Manifest | Manifest[]].flat().filter((each) => each !== null);
function named(manifests: Manifest[], name: string): Manifest["spec"] {
  const found = manifests.find(({ metadata }) => metadata.name === name);
  if (found === undefined) throw new Error(`no manifest named ${name}`);
  return found.spec;
}

const files = [
  ...new Glob("deploy/services/*/kubernetes.yaml").scanSync(root),
  "deploy/environments/k3s-staging/app/setup.yaml",
];
const workloads = (await Promise.all(files.map(read)))
  .flat()
  .filter(({ kind }) => ["Deployment", "StatefulSet", "DaemonSet", "Job"].includes(kind));
const policies = await read("deploy/environments/k3s-staging/app/network.yaml");

test("every workload names its user and limits, and outside images are pinned by digest", () => {
  expect(workloads.length).toBeGreaterThan(15);
  for (const { metadata, spec } of workloads) {
    const { securityContext, containers = [] } = spec.template?.spec ?? {};
    // hardening.yaml patches the first container only.
    expect(containers, metadata.name).toHaveLength(1);
    expect(securityContext?.runAsUser, metadata.name).toBeGreaterThan(0);
    expect(containers[0]?.resources?.limits, metadata.name).toBeDefined();
    expect(containers[0]?.image, metadata.name).toMatch(/^unset\/[a-z-]+$|@sha256:[0-9a-f]{64}$/);
  }
});

test("hardening.yaml reaches every kind of workload", async () => {
  type Kustomization = { patches: { path?: string; target: { kind: string } }[] };
  const patched: string[] = [];
  for (const folder of ["app", "edge"]) {
    const path = `${root}deploy/environments/k3s-staging/${folder}/kustomization.yaml`;
    const { patches } = YAML.parse(await Bun.file(path).text()) as Kustomization;
    patched.push(...patches.filter((patch) => patch.path === "../hardening.yaml").map(({ target }) => target.kind));
  }
  expect(patched.sort()).toEqual(["DaemonSet", "Deployment", "Job", "StatefulSet"]);
});

test("the network is closed unless a rule opens it, and no rule opens it to every address", () => {
  expect(named(policies, "default-deny") as object).toEqual({ podSelector: {}, policyTypes: ["Ingress", "Egress"] });
  for (const { metadata, spec } of policies) {
    // The databases' instance managers call the Kubernetes API, whose address is each node's own.
    const open = (spec.egress ?? []).filter(({ to }) => to === undefined).flatMap(({ ports }) => ports ?? []);
    const allowed = ["postgres", "plc-db"].includes(metadata.name) ? [{ port: 6443 }] : [];
    expect(open, metadata.name).toEqual(allowed);
    expect(
      (spec.ingress ?? []).every(({ from }) => from !== undefined),
      metadata.name,
    ).toBe(true);
  }
});

test("the plugin runner and the image worker open no connection", () => {
  for (const name of ["plugin-runner", "image-worker"]) {
    expect(named(policies, name).egress).toBeUndefined();
    expect(named(policies, name)).toMatchObject({ policyTypes: ["Ingress", "Egress"] });
  }
});

test("they and the PDS start only once their network rules hold", () => {
  for (const name of ["plugin-runner", "image-worker", "pds"]) {
    expect(named(workloads, name).template?.spec.initContainers, name).toMatchObject([
      {
        name: "await-policy",
        image: name === "pds" ? (expect.stringMatching(/^oven\/bun:.*@sha256:/) as string) : `unset/${name}`,
        // hardening.yaml does not reach an init container.
        securityContext: {
          allowPrivilegeEscalation: false,
          readOnlyRootFilesystem: true,
          capabilities: { drop: ["ALL"] },
        },
      },
    ]);
  }
});

test("the two that handle what strangers wrote are nobody on the node", () => {
  for (const name of ["plugin-runner", "image-worker"]) {
    expect(named(workloads, name).template?.spec.hostUsers, name).toBe(false);
  }
});

test("no database logs a statement's text or its values", async () => {
  type Database = { kind: string; spec: { postgresql?: { parameters?: object } } };
  const databases = ((await Promise.all(files.map(read))).flat() as Database[]).filter(
    ({ kind }) => kind === "Cluster",
  );
  expect(databases).toHaveLength(2);
  for (const { spec } of databases) {
    expect(spec.postgresql?.parameters).toMatchObject({
      log_min_duration_statement: "-1",
      log_min_error_statement: "panic",
      log_parameter_max_length: "0",
      log_parameter_max_length_on_error: "0",
    });
  }
});

test("what this cluster runs beside our images is what Compose runs", async () => {
  for (const service of ["valkey", "mailpit", "traefik", "openfga", "rustfs"]) {
    const compose = YAML.parse(await Bun.file(`${root}deploy/services/${service}/compose.yaml`).text()) as {
      services: Record<string, { image?: string }>;
    };
    const pinned = Object.values(compose.services).flatMap(({ image }) => (image === undefined ? [] : [image]));
    const running = (await read(`deploy/services/${service}/kubernetes.yaml`)).flatMap(({ spec }) =>
      (spec?.template?.spec.containers ?? []).map(({ image }) => image),
    );
    expect(running.length, service).toBeGreaterThan(0);
    expect(
      running.filter((image) => !pinned.includes(image)),
      service,
    ).toEqual([]);
  }
});

test("one indexer reads Tap", () => {
  expect(named(workloads, "indexer")).toMatchObject({ replicas: 1, strategy: { type: "Recreate" } });
  expect(named(policies, "tap").ingress).toEqual([
    { ports: [{ port: 2480 }], from: [{ podSelector: { matchLabels: { app: "indexer" } } }] },
  ]);
});

test("the API's and graph worker's pools fit the 84 connections the backend role may hold", async () => {
  const shared = await Bun.file(`${root}deploy/environments/k3s-staging/app/api.env`).text();
  const setting = (name: string, key: string) =>
    Number(
      named(workloads, name).template?.spec.containers[0]?.env?.find((each) => each.name === key)?.value ??
        new RegExp(`^${key}=(\\d+)$`, "m").exec(shared)?.[1],
    );
  const pools = (name: string) => setting(name, "PG_POOL_MAX") + setting(name, "LOCK_POOL_MAX");
  // Beside those, the lock pools of a fixed size, as in staging-connection-budget.test.ts.
  const api = (named(workloads, "api").replicas ?? 1) * (pools("api") + 4 + 7 * 2);
  expect(api + pools("graph-worker") + 1 + 2).toBeLessThanOrEqual(84);
});
