// The nightly backup (deploy/environments/staging/backup): every data volume of staging and of the chat browser
// practice stack is backed up or skipped for a stated reason, each dump runs as its server's own user, and the backup
// store stays apart from the app's RustFS (its own bucket, keys and network) behind plain S3 settings.
import { $ } from "bun";
import { describe, expect, test } from "bun:test";
import { dirname, join } from "node:path";

type Service = {
  image?: string;
  environment?: Record<string, string>;
  volumes?: (string | { type?: string; source?: string; target?: string })[];
  extends?: { file: string; service: string };
};
type Compose = {
  services: Record<string, Service>;
  volumes?: Record<string, unknown>;
  secrets?: Record<string, { file?: string }>;
};
type Target = {
  kind: string;
  name: string;
  volume: string;
  database?: string | undefined;
  user?: string | undefined;
  reason?: string;
};

/** The image restic's own release workflow published and signed. Another one is checked before it stands here. */
const RESTIC = "ghcr.io/restic/restic:0.20.0@sha256:ccb3af1abb107769156f339823d746722eba67bed2d0590a775a566ae7fc2454";
const root = join(import.meta.dir, "..");
const environments = join(root, "deploy", "environments");
const backup = join(environments, "staging", "backup");

// The chat browser stack includes its groups, so Compose flattens it; the staging file is already flat.
const loaded = new Map<string, Compose>();
const load = async (path: string): Promise<Compose> => {
  const known = loaded.get(path);
  if (known) return known;
  const compose = await read(path);
  loaded.set(path, compose);
  return compose;
};
const read = async (path: string): Promise<Compose> => {
  if (!path.includes("/chatbrowser/")) return Bun.YAML.parse(await Bun.file(path).text()) as Compose;
  const flat = Bun.spawnSync(
    [
      "docker",
      "compose",
      "--env-file",
      "/dev/null",
      "-f",
      path,
      "config",
      "--no-interpolate",
      "--no-env-resolution",
      "--format",
      "json",
    ],
    { cwd: dirname(path) },
  );
  if (flat.exitCode !== 0) throw new Error(`docker compose config failed for ${path}: ${flat.stderr.toString()}`);
  const compose = JSON.parse(flat.stdout.toString()) as Compose;
  for (const service of Object.values(compose.services)) {
    const environment = service.environment as Record<string, string> | string[] | undefined;
    if (Array.isArray(environment)) {
      service.environment = Object.fromEntries(
        environment.map((item) => item.split(/=(.*)/s).slice(0, 2) as [string, string]),
      );
    }
  }
  return compose;
};

async function resolved(path: string, name: string): Promise<Service> {
  const service = (await load(path)).services[name];
  if (!service) throw new Error(`${name} is not in ${path}`);
  if (!service.extends) return service;
  const base = await resolved(join(dirname(path), service.extends.file), service.extends.service);
  return {
    ...base,
    ...service,
    environment: { ...base.environment, ...service.environment },
    volumes: service.volumes ?? base.volumes ?? [],
  };
}

const namedVolumes = (service: Service): string[] =>
  (service.volumes ?? []).flatMap((volume) => {
    const source =
      typeof volume === "string" ? volume.split(":")[0] : volume.type === "volume" ? volume.source : undefined;
    return source && !source.startsWith(".") && !source.startsWith("/") && !source.startsWith("$") ? [source] : [];
  });

async function targets(file: string): Promise<Target[]> {
  return (await Bun.file(join(backup, file)).text())
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("#"))
    .map((line) => {
      const [kind = "", name = "", ...rest] = line.trim().split(/\s+/);
      if (kind === "skip") return { kind, name, volume: name, reason: rest.join(" ") };
      const [volume = "", database, user] = rest;
      return { kind, name, volume, database, user };
    });
}

const stacks = [
  { stack: "staging", compose: join(environments, "staging", "compose.coolify.yaml"), targets: "targets" },
  { stack: "chatbrowser", compose: join(environments, "chatbrowser", "compose.yaml"), targets: "targets.chatbrowser" },
];

describe.each(stacks)("$stack backup targets", ({ compose: path, targets: file }) => {
  test("every named volume is backed up, or skipped with a reason", async () => {
    const compose = await load(path);
    const listed = await targets(file);
    for (const target of listed) {
      expect(["pg", "files", "skip"]).toContain(target.kind);
      expect(Object.keys(compose.volumes ?? {})).toContain(target.volume);
      if (target.kind === "skip") expect(target.reason).not.toBe("");
    }
    const covered = new Set(listed.map((target) => target.volume));
    expect(Object.keys(compose.volumes ?? {}).filter((volume) => !covered.has(volume))).toEqual([]);
    expect(new Set(listed.map((target) => target.name)).size).toBe(listed.length);
  });

  test("each dump runs as its Postgres server's own user", async () => {
    const compose = await load(path);
    for (const target of (await targets(file)).filter((target) => target.kind === "pg")) {
      const owners = [];
      for (const name of Object.keys(compose.services)) {
        const service = await resolved(path, name);
        if (namedVolumes(service).includes(target.volume)) owners.push(service);
      }
      expect(owners).toHaveLength(1);
      const [server] = owners;
      expect(server?.image).toStartWith("postgres:");
      expect(target.database).toBeTruthy();
      expect(target.user).toBe(server?.environment?.POSTGRES_USER ?? "postgres");
    }
  });
});

describe("backup store", () => {
  test("its bucket and keys are not the app's", async () => {
    const staging = await load(join(environments, "staging", "compose.coolify.yaml"));
    const store = await load(join(backup, "compose.yaml"));
    const buckets = (await Bun.file(join(backup, "buckets.json")).json()) as string[];
    expect(buckets).toEqual(["unset-backups"]);
    expect(staging.services.rustfs?.environment?.RUSTFS_BUCKET).not.toBe("unset-backups");
    expect(store.services["rustfs-backup"]?.environment?.RUSTFS_BUCKET).toBe("unset-backups");
    const appFiles = new Set(Object.values(staging.secrets ?? {}).map((secret) => secret.file));
    const storeFiles = Object.values(store.secrets ?? {}).map((secret) => secret.file);
    expect(storeFiles).toHaveLength(4);
    expect(storeFiles.filter((file) => appFiles.has(file))).toEqual([]);
  });

  test("backup-writer reaches unset-backups only", async () => {
    const policy = (await Bun.file(join(backup, "writer-policy.json")).json()) as {
      Statement: { Effect: string; Resource: string[] }[];
    };
    const resources = policy.Statement.flatMap((statement) => statement.Resource);
    expect(policy.Statement.every((statement) => statement.Effect === "Allow")).toBe(true);
    expect(resources.every((resource) => /^arn:aws:s3:::unset-backups(\/\*)?$/.test(resource))).toBe(true);
  });

  test("the scripts name no store, only plain S3 settings", async () => {
    for (const script of ["backup.sh", "restore-drill.sh", "common.sh"]) {
      expect((await Bun.file(join(backup, script)).text()).toLowerCase()).not.toContain("rustfs");
    }
  });

  test("the drill uses staging's own pinned Postgres and Bun", async () => {
    const staging = await load(join(environments, "staging", "compose.coolify.yaml"));
    const common = await Bun.file(join(backup, "common.sh")).text();
    const image = (name: string) => common.match(new RegExp(`^${name}=(\\S+)$`, "m"))?.[1];
    expect(image("POSTGRES_IMAGE")).toBe(staging.services.postgres?.image);
    expect(image("BUN_IMAGE")).toBe(staging.services.plc?.image);
    expect(image("RESTIC_IMAGE")).toBe(RESTIC);
  });

  test("restic is named only where a backup is made or put back, always as the one release we checked", async () => {
    // The advisory list names it without a version, and this file is the test.
    const others = [":!scripts/repository-advisories.json", ":!scripts/staging-backup.test.ts"];
    const files = (await $`git grep -lF restic/restic -- . ${others}`.cwd(root).text()).trim().split("\n");
    expect(files).toEqual([
      "deploy/environments/k3s-staging/app/backup.yaml",
      "deploy/environments/k3s-staging/backup/restore.yaml",
      "deploy/environments/staging/backup/common.sh",
    ]);
    const named = await Promise.all(files.map((file) => Bun.file(join(root, file)).text()));
    expect(new Set(named.join("\n").match(/\S*restic\/restic\S*/g))).toEqual(
      new Set([RESTIC, `RESTIC_IMAGE=${RESTIC}`]),
    );
  });
});
