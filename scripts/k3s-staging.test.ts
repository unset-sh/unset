// The K3s environment's manifests (deploy/environments/k3s-staging) keep Compose's hardening and networks. They are
// read as files, because CI has no kubectl to render them; the app namespace's `restricted` policy and network-test.sh
// check the running pods.
import { BlockList } from "node:net";
import { describe, expect, test } from "bun:test";
import { Glob, YAML } from "bun";

const root = new URL("..", import.meta.url).pathname;
type Rule = { ports?: { port: number }[]; to?: object[]; from?: object[] };
type Container = {
  image: string;
  resources?: { limits?: object };
  securityContext?: object;
  env?: { name: string; value?: string }[];
  livenessProbe?: { exec?: { command: string[] } };
};
type Pod = {
  hostUsers?: boolean;
  securityContext?: { runAsUser?: number };
  initContainers?: (Container & { name: string })[];
  containers: Container[];
};
type Manifest = {
  kind: string;
  metadata: { name: string; namespace?: string };
  spec: {
    replicas?: number;
    ingress?: Rule[];
    egress?: Rule[];
    template?: { spec: Pod };
    jobTemplate?: { spec: { template: { spec: Pod } } };
  };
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
  ...["app/setup.yaml", "app/backup.yaml", "app/attention.yaml", "backup/restore.yaml"].map(
    (file) => `deploy/environments/k3s-staging/${file}`,
  ),
];
const manifests = (await Promise.all(files.map(read))).flat();
const workloads = manifests
  .map((each) => (each.kind === "CronJob" ? { ...each, spec: { ...each.spec, ...each.spec.jobTemplate?.spec } } : each))
  .filter(({ kind }) => ["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"].includes(kind));
const policies = await read("deploy/environments/k3s-staging/app/network.yaml");

/** A group range that holds nobody: no ping socket, since K3s lets pings past every network rule. */
const noPing = [{ name: "net.ipv4.ping_group_range", value: "1 0" }];

const locked = {
  allowPrivilegeEscalation: false,
  readOnlyRootFilesystem: true,
  capabilities: { drop: ["ALL"] },
};

test("the API offers the approved plugins in its image, each only as approved in the database", async () => {
  const settings = await Bun.file(`${root}deploy/environments/k3s-staging/app/api.env`).text();
  expect(settings.split("\n")).toContain("PLUGIN_SOURCE=bundle");
});

test("every workload is hardened and limited, and outside images are pinned by digest", () => {
  expect(workloads.length).toBeGreaterThan(15);
  for (const { metadata, spec } of workloads) {
    const pod = spec.template?.spec;
    expect(pod, metadata.name).toMatchObject({
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      securityContext: {
        runAsNonRoot: true,
        seccompProfile: { type: "RuntimeDefault" },
        sysctls: noPing,
      },
    });
    // Below that an id can belong to an account of the node.
    expect(pod?.securityContext?.runAsUser, metadata.name).toBeGreaterThan(10_000);
    for (const { image, resources, securityContext } of [...(pod?.initContainers ?? []), ...(pod?.containers ?? [])]) {
      expect(securityContext, metadata.name).toEqual(locked);
      expect(resources?.limits, metadata.name).toBeDefined();
      // deploy.sh puts the release's digest in place of `:release`, and refuses an image without one.
      expect(image, metadata.name).toMatch(/^unset\/[a-z-]+:release$|@sha256:[0-9a-f]{64}$/);
    }
  }
});

test("the databases' pods can send no ping, and keep what the operator would set without that", async () => {
  const clusters = [
    ...(await read("deploy/services/postgres/kubernetes.yaml")),
    ...(await read("deploy/services/atproto/kubernetes.yaml")),
    ...(await read("deploy/services/ozone/kubernetes.yaml")),
  ].filter(({ kind }) => kind === "Cluster");
  expect(clusters).toHaveLength(3);
  for (const { spec } of clusters)
    expect(spec).toMatchObject({ podSecurityContext: { runAsNonRoot: true, fsGroup: 26, sysctls: noPing } });
});

test("the image builder is root only in its own user namespace, and not privileged", async () => {
  const [builder] = (await read("deploy/environments/k3s-staging/builder/builder.yaml")) as unknown as { spec: Pod }[];
  expect(builder?.spec).toMatchObject({
    hostUsers: false,
    automountServiceAccountToken: false,
    securityContext: { seccompProfile: { type: "RuntimeDefault" } },
  });
  expect(builder?.spec.containers).toHaveLength(1);
  const settings = builder?.spec.containers[0]?.securityContext;
  expect(settings).toMatchObject({
    readOnlyRootFilesystem: true,
    capabilities: { drop: ["ALL"] },
  });
  expect(settings).not.toHaveProperty("privileged");
  expect(settings).not.toHaveProperty("seccompProfile");
});

test("the network is closed unless a rule opens it, and no rule opens it to every address", () => {
  expect(named(policies, "default-deny") as object).toEqual({
    podSelector: {},
    policyTypes: ["Ingress", "Egress"],
  });
  for (const { metadata, spec } of policies) {
    // The databases' instance managers call the Kubernetes API, whose address is each node's own.
    const open = (spec.egress ?? []).filter(({ to }) => to === undefined).flatMap(({ ports }) => ports ?? []);
    const allowed = ["postgres", "plc-db", "ozone-db"].includes(metadata.name) ? [{ port: 6443 }] : [];
    expect(open, metadata.name).toEqual(allowed);
    expect(
      (spec.ingress ?? []).every(({ from }) => from !== undefined),
      metadata.name,
    ).toBe(true);
  }
});

test("the way to the internet waits for its day, and opens no private address", async () => {
  const [rule, ...others] = await read("deploy/environments/k3s-staging/public-egress.yaml");
  expect(others).toEqual([]);
  // Applied by hand only: no phase, no list of resources and no script names it but the one that tests it.
  expect(rule?.metadata).toEqual({ name: "public-egress", namespace: "unset" });
  const scripts = [...new Glob("deploy/environments/k3s-staging/{*.sh,app/*.yaml,edge/*.yaml}").scanSync(root)];
  for (const path of scripts)
    expect(await Bun.file(root + path).text(), path).not.toMatch(/apply.*public-egress|- .*public-egress\.yaml/);
  const [way, ...more] = rule?.spec.egress ?? [];
  expect(more).toEqual([]);
  expect(way?.ports).toEqual([{ port: 443 }]);
  const [to] = way?.to as { ipBlock: { cidr: string; except: string[] } }[];
  const closed = new BlockList();
  for (const range of to?.ipBlock.except ?? []) {
    const [net = "", bits] = range.split("/");
    closed.addSubnet(net, Number(bits));
  }
  // The edges of each range a home network, the cluster (10.42 and 10.43) or a cloud's metadata can have.
  for (const address of [
    ...["10.0.0.0", "10.42.0.1", "10.43.0.1", "10.255.255.255", "172.16.0.0", "172.31.255.255", "192.168.0.0"],
    ...["192.168.255.255", "100.64.0.0", "100.127.255.255", "169.254.169.254", "127.0.0.1", "0.0.0.0", "224.0.0.1"],
  ])
    expect(closed.check(address), address).toBe(true);
  for (const address of ["1.1.1.1", "172.15.255.255", "172.32.0.0", "100.63.255.255", "192.167.255.255"])
    expect(closed.check(address), address).toBe(false);
});

test("the PDS and Ozone reach what they ask of the site at its own name, and nothing else", async () => {
  type Routes = {
    http: {
      routers: Record<string, { entryPoints: string[]; rule: string; service: string }>;
    };
  };
  const routes = YAML.parse(await Bun.file(`${root}deploy/environments/k3s-staging/edge/routes.yaml`).text()) as Routes;
  const inner = Object.values(routes.http.routers).filter(
    ({ entryPoints, service }) => entryPoints.includes("internal") && service === "web",
  );
  const rules = inner.map(({ rule }) => rule).join("\n");
  // The paths the web serves without a session (apps/web/src/lib/server/agents/paths.ts).
  for (const name of ["confirmRegistration", "notifySpaceUpdate"])
    expect(rules).toContain(`Path(\`/xrpc/com.atproto.space.${name}\`)`);
  // Who unset is as a reporter: its document, and where the handle in it leads.
  for (const name of ["did.json", "atproto-did"]) expect(rules).toContain(`Path(\`/.well-known/${name}\`)`);
  // Nothing else of the site is open to the pods.
  expect(rules).not.toContain("PathPrefix");
  expect(inner.every(({ rule }) => rule.includes("Path(") && rule.includes("Method("))).toBe(true);
});

test("the plugin runner and the image worker open no connection", () => {
  for (const name of ["plugin-runner", "image-worker"]) {
    expect(named(policies, name).egress).toBeUndefined();
    expect(named(policies, name)).toMatchObject({
      policyTypes: ["Ingress", "Egress"],
    });
  }
});

test("they, the PDS, Ozone and SearXNG start only once their network rules hold", () => {
  for (const name of ["plugin-runner", "image-worker", "pds", "ozone", "searxng"]) {
    const waits = named(workloads, name).template?.spec.initContainers;
    expect(waits, name).toMatchObject([{ name: "await-policy", securityContext: locked }]);
    // Apart, not as a matcher above: Bun 1.4.4 writes the matcher into the manifests the other tests read.
    expect(waits?.[0]?.image, name).toMatch(
      ["pds", "ozone", "searxng"].includes(name) ? /^oven\/bun:.*@sha256:/ : new RegExp(`^unset/${name}:release$`),
    );
  }
});

test("those that handle what strangers wrote are nobody on the node", () => {
  for (const name of ["plugin-runner", "image-worker", "searxng", "smokescreen"]) {
    expect(named(workloads, name).template?.spec.hostUsers, name).toBe(false);
  }
});

test("no database logs a statement's text, its values or a refusal that quotes them", async () => {
  type Database = {
    kind: string;
    spec: { postgresql?: { parameters?: object } };
  };
  const databases = ((await Promise.all(files.map(read))).flat() as Database[]).filter(
    ({ kind }) => kind === "Cluster",
  );
  expect(databases).toHaveLength(3);
  for (const { spec } of databases) {
    expect(spec.postgresql?.parameters).toMatchObject({
      log_min_duration_statement: "-1",
      log_min_messages: "log",
      log_min_error_statement: "panic",
      log_parameter_max_length: "0",
      log_parameter_max_length_on_error: "0",
    });
  }
});

test("what this cluster runs beside our images is what Compose runs", async () => {
  for (const service of ["valkey", "mailpit", "traefik", "rustfs", "ozone", "searxng", "smokescreen"]) {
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

test("a process that waits for a dependency is not restarted for it", () => {
  // The runner's checks have a test of their own, and web and the API are asked for an open port only.
  for (const name of ["indexer", "image-worker"]) {
    const { template } = named(workloads, name);
    const asked = template?.spec.containers[0]?.livenessProbe?.exec?.command.join(" ");
    expect(asked, name).toContain("/health/live'");
  }
});

test("a plugin runner that is finishing its runs gets no new ones and is not restarted for it", () => {
  expect(named(workloads, "plugin-runner").template?.spec.containers[0]).toMatchObject({
    readinessProbe: { httpGet: { path: "/health" } },
    livenessProbe: { httpGet: { path: "/health/live" } },
  });
});

test("the edges of all nodes together allow no more password tries than staging's one", async () => {
  type Limit = { average: number; period: string; burst: number };
  const limit = async (path: string) => {
    const { http } = YAML.parse(await Bun.file(root + path).text()) as {
      http: { middlewares: Record<string, { rateLimit?: Limit }> };
    };
    const found = http.middlewares["password-per-address"]?.rateLimit;
    if (found === undefined) throw new Error(`no limit on password tries in ${path}`);
    return found;
  };
  const here = await limit("deploy/environments/k3s-staging/edge/routes.yaml");
  const staging = await limit("deploy/environments/staging/traefik/pds.yaml");
  // One edge on each of the three nodes, and each counts alone.
  expect(here.period).toBe(staging.period);
  expect(here.average * 3).toBeLessThanOrEqual(staging.average);
  expect(here.burst * 3).toBeLessThanOrEqual(staging.burst);
});

test("every node keeps the image of each of our services, so a pod can move while the registry is away", () => {
  const ours = ({ template }: Manifest["spec"]) =>
    [...(template?.spec.initContainers ?? []), ...(template?.spec.containers ?? [])]
      .map(({ image }) => image)
      .filter((image) => image.startsWith("unset/"));
  const services = workloads.filter(({ kind }) => ["Deployment", "StatefulSet"].includes(kind));
  const needed = new Set(services.flatMap(({ spec }) => ours(spec)));
  expect(needed.size).toBeGreaterThan(4);
  expect(ours(named(workloads, "images")).toSorted()).toEqual([...needed].toSorted());
});

test("the indexer goes by the API's own word on whether members are real", async () => {
  const from = (key: string) => ({ valueFrom: { configMapKeyRef: { name: "api", key } } });
  const env = named(workloads, "indexer").template?.spec.containers[0]?.env;
  expect(env).toContainEqual({ name: "WEB_ORIGIN", ...from("WEB_ORIGIN") } as never);
  const optional = { valueFrom: { configMapKeyRef: { name: "api", key: "PICTURE_CHECK", optional: true } } };
  expect(env).toContainEqual({ name: "PICTURE_CHECK", ...optional } as never);
  const compose = YAML.parse(await Bun.file(`${root}deploy/environments/staging/compose.coolify.yaml`).text()) as {
    services: Record<string, { environment: Record<string, string> }>;
  };
  const word = (service: string) => {
    const { WEB_ORIGIN, PICTURE_CHECK } = compose.services[service]?.environment ?? {};
    return { WEB_ORIGIN, PICTURE_CHECK };
  };
  expect(word("api").WEB_ORIGIN).toStartWith("https://");
  expect(word("indexer")).toEqual(word("api"));
});

describe("the setting by which the API reads Tap in the indexer's place", () => {
  type Change = { op: "add" | "replace"; path: string; value: unknown };
  type Json = Record<string, unknown>;
  const folder = `${root}deploy/environments/k3s-staging`;
  const yaml = async (path: string) => YAML.parse(await Bun.file(`${folder}/${path}`).text()) as Json;

  /** The manifest `name` with the setting's changes made, as kustomize makes them. */
  async function changed(from: Manifest[], kind: string, name: string): Promise<Manifest["spec"]> {
    const found = structuredClone(from.find((each) => each.kind === kind && each.metadata.name === name));
    const { patches } = (await yaml("index-in-api/kustomization.yaml")) as {
      patches: { target: { kind: string; name: string }; patch: string }[];
    };
    const { patch } = patches.find(({ target }) => target.kind === kind && target.name === name) ?? {};
    if (found === undefined || patch === undefined) throw new Error(`the setting changes no ${kind} ${name}`);
    for (const { op, path, value } of YAML.parse(patch) as Change[]) {
      const steps = path.split("/").slice(1);
      const last = steps.pop() ?? "";
      const at = steps.reduce<unknown>((within, step) => (within as Json)[step], found);
      if (op === "add") {
        expect([last, Array.isArray(at)]).toEqual(["-", true]);
        (at as unknown[]).push(value);
      } else {
        expect(at).toHaveProperty(last);
        (at as Json)[last] = value;
      }
    }
    return found.spec;
  }

  test("is one line of the app, and on", async () => {
    expect((await yaml("app/kustomization.yaml")).components).toEqual(["../index-in-api"]);
  });

  test("starts no indexer, and gives the API its login, Tap's password and the way to Tap, which nobody else has", async () => {
    expect(await changed(workloads, "Deployment", "indexer")).toMatchObject({ replicas: 0 });
    const pod = (await changed(workloads, "Deployment", "api")).template?.spec as Pod & { volumes: object[] };
    const env = [
      { name: "TAP_URL", value: "http://tap:2480" },
      { name: "TAP_ADMIN_PASSWORD_FILE", value: "/run/indexer/tap_admin_password" },
      { name: "PG_INDEXER_PASSWORD_FILE", value: "/run/indexer/pg_indexer_password" },
    ];
    for (const each of env) expect(pod.containers[0]?.env).toContainEqual(each);
    expect(pod.containers[0]).toHaveProperty(
      "volumeMounts",
      expect.arrayContaining([{ name: "indexer", mountPath: "/run/indexer", readOnly: true }]),
    );
    const items = ["tap_admin_password", "pg_indexer_password"].map((key) => ({ key, path: key }));
    // Kubernetes reads 0440 as octal, and Bun, as YAML 1.2, does not.
    expect(pod.volumes).toContainEqual({ name: "indexer", secret: { secretName: "indexer", defaultMode: 440, items } });
    // Nobody misses the indexer, and a copy of the API is expected to read in its place.
    const { jobTemplate } = (await changed(workloads, "CronJob", "attention")) as unknown as {
      jobTemplate: { spec: Manifest["spec"] };
    };
    expect(jobTemplate.spec.template?.spec.containers[0]?.env).toEqual([
      { name: "ATTENTION_HOSTS", value: `api-probe:reading-api:${String(named(workloads, "api").replicas)}` },
    ]);
    const to = [{ podSelector: { matchLabels: { app: "tap" } } }];
    expect((await changed(policies, "NetworkPolicy", "api")).egress).toContainEqual({ ports: [{ port: 2480 }], to });
    const from = [{ podSelector: { matchLabels: { app: "api" } } }];
    expect((await changed(policies, "NetworkPolicy", "tap")).ingress).toEqual([{ ports: [{ port: 2480 }], from }]);
  });
});

test("without the setting, one indexer reads Tap, and the API holds nothing for it", async () => {
  expect(JSON.stringify([named(workloads, "api"), named(policies, "api").egress])).not.toMatch(/tap|indexer/i);
  const settings = await Bun.file(`${root}deploy/environments/k3s-staging/app/api.env`).text();
  expect(settings).not.toMatch(/^(TAP|PG_INDEXER)_/m);
  expect(named(workloads, "indexer")).toMatchObject({
    replicas: 1,
    strategy: { type: "Recreate" },
  });
  expect(named(policies, "tap").ingress).toEqual([
    {
      ports: [{ port: 2480 }],
      from: [{ podSelector: { matchLabels: { app: "indexer" } } }],
    },
  ]);
});

describe("search", () => {
  const dns = {
    ports: [{ port: 53, protocol: "UDP" }, { port: 53 }],
    to: [
      {
        namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } },
        podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
      },
    ],
  };

  test("only the API reaches SearXNG, which opens nothing but Smokescreen and DNS", () => {
    expect(named(policies, "searxng") as object).toEqual({
      podSelector: { matchLabels: { app: "searxng" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [{ ports: [{ port: 8080 }], from: [{ podSelector: { matchLabels: { app: "api" } } }] }],
      egress: [{ ports: [{ port: 4750 }], to: [{ podSelector: { matchLabels: { app: "smokescreen" } } }] }, dns],
    });
  });

  test("only SearXNG reaches Smokescreen, which opens the web's ports at public addresses only", () => {
    expect(named(policies, "smokescreen") as object).toEqual({
      podSelector: { matchLabels: { app: "smokescreen" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [{ ports: [{ port: 4750 }], from: [{ podSelector: { matchLabels: { app: "searxng" } } }] }],
      egress: [
        {
          ports: [{ port: 80 }, { port: 443 }],
          to: [
            {
              ipBlock: {
                cidr: "0.0.0.0/0",
                // Private, shared, local, multicast and reserved (https://www.iana.org/assignments/iana-ipv4-special-registry/).
                except: [
                  "0.0.0.0/8",
                  "10.0.0.0/8",
                  "100.64.0.0/10",
                  "127.0.0.0/8",
                  "169.254.0.0/16",
                  "172.16.0.0/12",
                  "192.0.0.0/24",
                  "192.168.0.0/16",
                  "198.18.0.0/15",
                  "224.0.0.0/3",
                ],
              },
            },
          ],
        },
        dns,
      ],
    });
  });

  test("no other pod is let out to addresses instead of pods", () => {
    const out = policies.filter(({ spec }) => JSON.stringify(spec.egress ?? []).includes("ipBlock"));
    expect(out.map(({ metadata }) => metadata.name)).toEqual(["smokescreen"]);
  });

  test("both run as Compose runs them: the same limits on the way out, the same settings and plugins", async () => {
    type Service = { command?: string[]; entrypoint?: string[]; volumes?: string[] };
    const compose = async (name: string) => {
      const file = YAML.parse(await Bun.file(`${root}deploy/services/${name}/compose.yaml`).text()) as {
        services: Record<string, Service>;
      };
      return file.services[name];
    };
    type Running = { command?: string[]; args?: string[]; volumeMounts?: { mountPath: string; subPath?: string }[] };
    const running = (name: string) => named(workloads, name).template?.spec.containers[0] as Running | undefined;

    expect(running("smokescreen")?.args).toEqual((await compose("smokescreen"))?.command ?? []);
    const searxng = await compose("searxng");
    // Compose reads `$` as its own, so its file doubles it.
    expect(running("searxng")?.command).toEqual((searxng?.entrypoint ?? []).map((each) => each.replaceAll("$$", "$")));
    const mounted = (running("searxng")?.volumeMounts ?? []).flatMap(({ mountPath, subPath }) =>
      subPath === undefined ? [] : [mountPath],
    );
    expect(mounted.toSorted()).toEqual((searxng?.volumes ?? []).map((each) => each.split(":")[1] ?? "").toSorted());
    const app = await Bun.file(`${root}deploy/environments/k3s-staging/app/kustomization.yaml`).text();
    for (const each of searxng?.volumes ?? [])
      expect(app).toContain(`../../../services/searxng/${each.split(":")[0]?.slice(2)}\n`);
  });

  test("the API is told where it is", async () => {
    const settings = await Bun.file(`${root}deploy/environments/k3s-staging/app/api.env`).text();
    expect(settings.split("\n")).toContain("SEARXNG_URL=http://searxng:8080");
  });
});

describe("mail", () => {
  test("the PDS and the API hand it to the catcher over TLS, and nobody else may", async () => {
    expect(named(policies, "mailpit").ingress).toEqual([
      {
        ports: [{ port: 1025 }],
        from: [{ podSelector: { matchLabels: { app: "pds" } } }, { podSelector: { matchLabels: { app: "api" } } }],
      },
    ]);
    expect(named(policies, "mailpit").egress).toBeUndefined();
    expect(named(workloads, "mailpit").template?.spec.containers[0]?.env).toContainEqual({
      name: "MP_SMTP_REQUIRE_STARTTLS",
      value: "true",
    });
    const settings = await Bun.file(`${root}deploy/environments/k3s-staging/app/api.env`).text();
    expect(settings.split("\n")).toContain("MAIL_SMTP_URL_FILE=/run/secrets/mail_smtp_url");
  });

  test("its way to a provider is no part of the app, and opens the two mail ports at public addresses only", async () => {
    expect(await Bun.file(`${root}deploy/environments/k3s-staging/app/kustomization.yaml`).text()).not.toContain(
      "mail/",
    );
    const outside = await read("deploy/environments/k3s-staging/mail/network.yaml");
    expect(outside.map(({ metadata }) => metadata.name)).toEqual(["mailpit-outside"]);
    const [mail, dns] = named(outside, "mailpit-outside").egress ?? [];
    const [web, sameDns] = named(policies, "smokescreen").egress ?? [];
    expect(mail).toEqual({ ports: [{ port: 465 }, { port: 587 }], to: web?.to ?? [] });
    expect(dns).toEqual(sameDns as Rule);
  });
});

describe("backup", () => {
  type Mounted = Container & {
    name?: string;
    command?: string[];
    volumeMounts?: { name: string; mountPath: string }[];
  };
  type Claimed = { volumes?: { persistentVolumeClaim?: { claimName: string } }[] };
  const podOf = (name: string) => named(workloads, name).template?.spec as Pod & Claimed & { affinity?: object };
  const scripts = `${root}deploy/environments/k3s-staging/backup`;
  /** What no backup holds, and why nothing is lost with it. */
  const SKIPPED: Record<string, string> = {
    "data-tap-0": "Tap reads it from the PDS again",
    "data-valkey-queue-0": "short-lived queue work",
    "data-rustfs-backup-0": "the backups themselves",
  };

  test("every volume and every database is saved, or left out for a stated reason", async () => {
    type Stateful = { volumeClaimTemplates?: { metadata: { name: string } }[] };
    const claims = manifests.flatMap(({ metadata, spec }) =>
      ((spec as Stateful | undefined)?.volumeClaimTemplates ?? []).map(
        (claim) => `${claim.metadata.name}-${metadata.name}-0`,
      ),
    );
    const saved = manifests
      .filter(({ kind, metadata }) => kind === "CronJob" && metadata.name.startsWith("backup-"))
      .flatMap(({ metadata }) =>
        (podOf(metadata.name).volumes ?? []).flatMap((each) => each.persistentVolumeClaim?.claimName ?? []),
      );
    expect(claims.length).toBeGreaterThan(5);
    expect([...saved, ...Object.keys(SKIPPED)].toSorted()).toEqual(claims.toSorted());
    const databases = manifests.filter(({ kind }) => kind === "Cluster").map(({ metadata }) => metadata.name);
    const dump = await Bun.file(`${scripts}/dump.sh`).text();
    const load = await Bun.file(`${scripts}/load.sh`).text();
    for (const each of databases.filter((name) => name !== "postgres")) expect(dump).toContain(`as ${each}-rw `);
    expect(dump).toContain("/data/dumps/unset.dump");
    expect(databases).toHaveLength(3);
    expect(load).toContain("$name-db-rw");
    // Before any API can start, nobody is signed in and no plugin is approved.
    const { initContainers = [], containers } = podOf("restore-unset");
    expect([...initContainers, ...containers].map((each) => (each as Mounted).name)).toEqual([
      "dump",
      "deletions",
      "load",
      "access",
      "levels",
      "plugins",
    ]);
    expect([...initContainers.slice(-2), containers[0]]).toMatchObject([
      { args: ["/app/packages/db/src/access-restore-cli.ts"] },
      { args: ["/app/packages/db/src/level-restore-cli.ts", "$(LEVELS_FROM)"] },
      { args: ["/app/packages/db/src/plugin-restore-cli.ts"] },
    ]);
    for (const each of ["pds", "group-host"])
      expect(podOf(`restore-${each}`).containers).toMatchObject([
        { name: "sessions", command: ["bun", "--no-env-file", "/backup/end-sessions.ts", "/volume", each] },
      ]);
  });

  test("a database's restore holds that one's password and reaches that one's server", () => {
    type Secrets = { volumes?: { name: string; secret?: { items?: { key: string }[] } }[] };
    for (const [each, role, cluster] of [
      ["unset", "migrator", "postgres"],
      ["plc", "plc", "plc-db"],
      ["ozone", "ozone", "ozone-db"],
    ] as const) {
      const held = (podOf(`restore-${each}`) as unknown as Secrets).volumes?.find(({ name }) => name === "password");
      expect(held?.secret?.items?.map(({ key }) => key)).toEqual(["data-ca.crt", `pg_${role}_password`]);
      expect(named(manifests, `restore-to-${each}`)).toMatchObject({
        podSelector: { matchLabels: { app: "restore-database", database: each } },
        egress: [{ to: [{ podSelector: { matchLabels: { "cnpg.io/cluster": cluster } } }] }],
      });
    }
  });

  test("the list of deleted accounts is read by a login that can read nothing else", () => {
    type Secrets = { volumes?: { secret?: { secretName: string } }[] };
    const secrets = ((podOf("backup-deletions") as Secrets).volumes ?? []).flatMap(
      ({ secret }) => secret?.secretName ?? [],
    );
    expect(secrets.toSorted()).toEqual(["backup", "backup-deletions"]);
  });

  test("what a restore applies names its namespace itself, as no kustomization does it there", async () => {
    const restore = await read("deploy/environments/k3s-staging/backup/restore.yaml");
    const elsewhere = restore.filter(({ metadata }) => metadata.namespace !== "unset");
    expect(restore.length).toBeGreaterThan(0);
    expect(elsewhere.map(({ metadata }) => metadata.name)).toEqual([]);
  });

  test("every backup and restore ends in time", () => {
    const jobs = [...manifests].filter(({ metadata }) => /^(backup|restore)-/.test(metadata.name));
    for (const { kind, metadata, spec } of jobs) {
      if (kind !== "Job" && kind !== "CronJob") continue;
      type Timed = { activeDeadlineSeconds?: number; jobTemplate?: { spec: { activeDeadlineSeconds?: number } } };
      const { activeDeadlineSeconds, jobTemplate } = spec as Timed;
      expect(jobTemplate?.spec.activeDeadlineSeconds ?? activeDeadlineSeconds, metadata.name).toBeGreaterThan(0);
    }
  });

  test("the store's size that the nightly check knows is its volume's", async () => {
    type Stateful = { volumeClaimTemplates?: { spec: { resources: { requests: { storage: string } } } }[] };
    const store = manifests.find(({ kind, metadata }) => kind === "StatefulSet" && metadata.name === "rustfs-backup");
    const [claim] = (store?.spec as Stateful | undefined)?.volumeClaimTemplates ?? [];
    const known = /^BACKUP_STORE_BYTES=(\d+)$/m.exec(
      await Bun.file(`${root}deploy/environments/k3s-staging/app/backup.env`).text(),
    );
    expect(`${String(Number(known?.[1]) / 1024 ** 3)}Gi`).toBe(claim?.spec.resources.requests.storage ?? "");
  });

  test("the way in from outside is a rule of its own, which only an open site gets", async () => {
    const edge = await read("deploy/environments/k3s-staging/edge/network.yaml");
    const open = [...manifests, ...edge].filter(({ metadata }) => {
      const { labels } = metadata as { labels?: Record<string, string> };
      return labels?.["unset.sh/phase"] === "open";
    });
    expect(open.map(({ kind, metadata }) => `${kind}/${metadata.name}`)).toEqual(["NetworkPolicy/traefik-public"]);
    const others = edge.filter(
      ({ metadata, spec }) =>
        metadata.name !== "traefik-public" &&
        JSON.stringify((spec as { ingress?: unknown }).ingress ?? []).includes("8443"),
    );
    expect(others).toEqual([]);
  });

  test("a volume is saved beside its service, and what is saved there can be put back", () => {
    for (const name of ["pds", "group-host", "rustfs"]) {
      const near = { topologyKey: "kubernetes.io/hostname", labelSelector: { matchLabels: { app: name } } };
      expect(podOf(`backup-${name}`).affinity as object).toEqual({
        podAffinity: { requiredDuringSchedulingIgnoredDuringExecution: [near] },
      });
      const saves = (podOf(`backup-${name}`).containers[0] as Mounted).command ?? [];
      const { initContainers = [], containers } = podOf(`restore-${name}`);
      const files = [...initContainers, ...containers].find((each) => (each as Mounted).name === "files");
      const puts = (files as Mounted | undefined)?.command ?? [];
      const paths = saves.filter((each) => each.startsWith("/data/"));
      expect(paths).toContain(`/data/${name}`);
      expect(puts.filter((each) => each.startsWith("/data/"))).toEqual(paths);
    }
  });

  test("a database file is saved as its copy alone", async () => {
    for (const name of ["pds", "group-host"]) {
      const { command = [] } = podOf(`backup-${name}`).containers[0] as Mounted;
      for (const end of [".sqlite", ".db"])
        for (const beside of ["", "-wal", "-shm", "-journal"])
          expect(command).toContain(`--exclude=/data/${name}/**/*${end}${beside}`);
      expect(podOf(`backup-${name}`).initContainers).toMatchObject([{ name: "copy" }]);
    }
    expect(await Bun.file(`${scripts}/copy-sqlite.ts`).text()).toContain("(sqlite|db)$");
  });

  test("it runs what Compose's backup runs, with the same key on its store", async () => {
    const common = await Bun.file(`${root}deploy/environments/staging/backup/common.sh`).text();
    const theirs = [...common.matchAll(/^(?:RESTIC|BUN)_IMAGE=(.+)$/gm)].map(([, image]) => image ?? "");
    expect(theirs).toHaveLength(2);
    const ours = workloads
      .filter(({ metadata }) => metadata.name.startsWith("backup-") || metadata.name.startsWith("restore-"))
      .flatMap(({ metadata }) => [...(podOf(metadata.name).initContainers ?? []), ...podOf(metadata.name).containers])
      .map(({ image }) => image);
    for (const each of theirs) expect(ours).toContain(each);
    expect(ours.filter((each) => /restic|bun/.test(each) && !theirs.includes(each))).toEqual([]);
    const app = await Bun.file(`${root}deploy/environments/k3s-staging/app/kustomization.yaml`).text();
    for (const each of ["account.sh", "writer-policy.json", "buckets.json"])
      expect(app).toContain(`../../staging/backup/${each}\n`);
    for (const each of new Glob("*.{sh,ts}").scanSync(scripts)) expect(app).toContain(`- ../backup/${each}\n`);
  });

  test("nothing but the backup's pods reaches its store, and they reach no address outside", () => {
    const callers = (named(policies, "rustfs-backup").ingress ?? []).flatMap(
      ({ from }) => (from ?? []) as { podSelector: { matchLabels: { app: string } } }[],
    );
    const names = callers.map(({ podSelector }) => podSelector.matchLabels.app);
    const pods = workloads.map(({ metadata }) => metadata.name).filter((name) => name.startsWith("backup-"));
    expect(names.toSorted()).toEqual(pods.toSorted());
    expect(named(policies, "rustfs-backup").egress).toBeUndefined();
  });

  test("the list of deleted accounts is saved every hour", () => {
    const { schedule, timeZone, ...rest } = named(manifests, "backup-deletions") as Record<string, unknown>;
    expect({ schedule, timeZone }).toEqual({ schedule: "15 * * * *", timeZone: "Etc/UTC" });
    // Whether a backup is paused is restore.sh's and deploy.sh's to say.
    for (const { spec } of manifests) expect(spec ?? {}).not.toHaveProperty("suspend");
    expect(rest).toMatchObject({ concurrencyPolicy: "Forbid" });
  });

  test("a restore waits for a person", async () => {
    const restore = await read("deploy/environments/k3s-staging/backup/restore.yaml");
    expect(restore.every(({ metadata }) => !("labels" in metadata))).toBe(true);
    for (const path of new Glob("deploy/environments/k3s-staging/{*.sh,app/*.yaml}").scanSync(root))
      expect(await Bun.file(root + path).text(), path).not.toMatch(/apply.*restore\.yaml|- .*restore\.yaml/);
  });
});

test("only the pod that looks for signs reaches the health answers, at every copy", () => {
  for (const name of ["api", "indexer"]) {
    expect(named(policies, name).ingress).toContainEqual({
      ports: [{ port: 8081 }],
      from: [{ podSelector: { matchLabels: { app: "attention" } } }],
    });
    const open = (named(policies, name).ingress ?? []).filter(({ ports }) => ports?.some(({ port }) => port === 8081));
    expect(open).toHaveLength(1);
    expect(named(manifests, `${name}-probe`)).toMatchObject({ clusterIP: "None", publishNotReadyAddresses: true });
    expect(named(workloads, name).template?.spec.containers[0]?.env).toContainEqual({
      name: "PROBE_HOST",
      value: "0.0.0.0",
    });
  }
  // As many copies are missed as should be there.
  const hosts = ["api", "indexer"].map((name) => `${name}-probe:${name}:${String(named(workloads, name).replicas)}`);
  expect(named(workloads, "attention").template?.spec.containers[0]?.env).toEqual([
    { name: "ATTENTION_HOSTS", value: hosts.join(",") },
  ]);
  // One failed look is a failed Job, which stays to be seen.
  expect(named(workloads, "attention")).toMatchObject({ backoffLimit: 0, failedJobsHistoryLimit: 3 });
});
