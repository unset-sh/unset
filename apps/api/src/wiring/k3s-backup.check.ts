// The cluster's backup, tried whole on this machine: made-up members in the databases and on a real PDS that keeps
// writing, saved by the scripts of deploy/environments/k3s-staging/backup in the images the cluster runs them in, and
// restored from the store alone. Not part of `bun run test`, since it needs Docker and those images:
//   bun run check:k3s-backup
// Set BACKUP_CHECK_NAME to name its containers and volumes; it removes those at the end and no others.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { endAccess } from "@unset-sh/db/access-restore";
import { runCommand } from "@unset-sh/db/migrate-cli";
import { createMigrateLogger } from "@unset-sh/db/migrate-log";
import { connect, MIGRATIONS } from "@unset-sh/db/migrate";
import { eraseRows } from "../libs/postgres/test-erasure.ts";
import { createPool } from "../libs/postgres/pool.ts";
import { docker, imageOf, startDirectory } from "./test-real-pds.ts";

const root = new URL("../../../..", import.meta.url).pathname;
const scripts = `${root}deploy/environments/k3s-staging/backup`;
const staging = `${root}deploy/environments/staging/backup`;
const name = process.env.BACKUP_CHECK_NAME ?? `unset-backup-${randomBytes(3).toString("hex")}`;
const common = await Bun.file(`${staging}/common.sh`).text();
const image = (key: string) => new RegExp(`^${key}_IMAGE=(.+)$`, "m").exec(common)?.[1] ?? "";
const RESTIC = image("RESTIC");
const POSTGRES = image("POSTGRES");
const BUN = image("BUN");
const store = Bun.YAML.parse(await Bun.file(`${staging}/compose.yaml`).text()) as {
  services: Record<string, { image: string }>;
};
const RUSTFS = store.services["backup-account"]?.image ?? "";

const containers = new Set<string>();
const volumes = new Set<string>();
const took: string[] = [];
const local = mkdtempSync(join(tmpdir(), "unset-backup-"));
const ALICE = `did:plc:${"a".repeat(24)}`;
const BOB = `did:plc:${"b".repeat(24)}`;
/** Deleted before the backup, so the backup says so itself. */
const CARA = `did:plc:${"c".repeat(24)}`;
const random = () => randomBytes(32).toString("hex");
const PASSWORDS = { migrator: random(), plc: random(), ozone: random(), backend: random(), reader: random() };

async function timed<T>(what: string, work: () => Promise<T>): Promise<T> {
  const from = performance.now();
  const result = await work();
  took.push(`${what}: ${((performance.now() - from) / 1000).toFixed(1)} s`);
  return result;
}
const volume = async (what: string) => {
  volumes.add(`${name}-${what}`);
  return await docker(["volume", "create", `${name}-${what}`]);
};
/** Puts files into a volume, through stdin, so that no secret is on a command line. */
async function fill(into: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files))
    await docker(
      ["run", "--rm", "-i", "-v", `${into}:/to`, "--entrypoint", "sh", POSTGRES, "-c", `cat > /to/${file}`],
      text,
    );
}
const start = async (what: string, args: string[]) => {
  containers.add(`${name}-${what}`);
  await docker(["run", "--detach", "--name", `${name}-${what}`, ...args]);
};
const addressOf = (what: string) =>
  docker(["inspect", `${name}-${what}`, "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"]);
const portOf = async (what: string, port: number) =>
  Number((await docker(["port", `${name}-${what}`, String(port)])).split("\n")[0]?.split(":").at(-1));
async function until(what: string, ready: () => Promise<unknown>) {
  for (const end = performance.now() + 60_000; performance.now() < end; await Bun.sleep(250))
    if (await ready().catch(() => false)) return;
  throw new Error(`${what} did not start`);
}

/** A server as the operator makes one from the manifest, with the other two databases on it. */
async function startPostgres(what: string) {
  const cluster = Bun.YAML.parse(await Bun.file(`${root}deploy/services/postgres/kubernetes.yaml`).text()) as {
    spec: { bootstrap: { initdb: { postInitTemplateSQL: string[]; postInitApplicationSQL: string[] } } };
  };
  const { postInitTemplateSQL, postInitApplicationSQL } = cluster.spec.bootstrap.initdb;
  await start(what, [
    ...[
      "-e",
      "POSTGRES_HOST_AUTH_METHOD=scram-sha-256",
      "-e",
      "POSTGRES_PASSWORD_FILE=/run/secrets/pg_migrator_password",
    ],
    ...["-v", `${name}-keys:/run/secrets:ro`, "-p", "127.0.0.1:0:5432", POSTGRES],
  ]);
  const su = (database: string, sql: string) =>
    docker(
      [
        "exec",
        "-i",
        `${name}-${what}`,
        "psql",
        "-X",
        "-q",
        "-At",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-d",
        database,
      ],
      sql,
    );
  await until(
    what,
    async () =>
      (await docker(["logs", `${name}-${what}`])).length >= 0 &&
      su("postgres", "SELECT 1")
        .then(() => docker(["exec", `${name}-${what}`, "pg_isready", "-q", "-h", "127.0.0.1"]))
        .then(() => true),
  );
  await docker([
    "exec",
    `${name}-${what}`,
    "sh",
    "-c",
    "cp /run/secrets/tls.key /run/secrets/tls.crt /var/lib/postgresql/ && chown postgres /var/lib/postgresql/tls.* && chmod 600 /var/lib/postgresql/tls.key",
  ]);
  await su("postgres", `ALTER SYSTEM SET ssl_cert_file = '/var/lib/postgresql/tls.crt'; `);
  await su("postgres", `ALTER SYSTEM SET ssl_key_file = '/var/lib/postgresql/tls.key'; `);
  await su("postgres", `ALTER SYSTEM SET ssl = on; `);
  await su("postgres", "SELECT pg_reload_conf()");
  // stderr is where it logs, and SHOW ssl says "on" also when the certificate could not be loaded.
  const logged = await $`docker logs ${name}-${what}`.quiet();
  if (/could not load|not reloaded|SSL error/.test(logged.stderr.toString()))
    throw new Error(logged.stderr.toString().slice(-1500));
  for (const role of ["migrator", "plc", "ozone"] as const)
    await su("postgres", `CREATE ROLE ${role} LOGIN PASSWORD '${PASSWORDS[role]}'`);
  await su("template1", postInitTemplateSQL.join(";\n"));
  await su("postgres", "CREATE DATABASE unset OWNER migrator TEMPLATE template1");
  await su("unset", postInitApplicationSQL.join(";\n"));
  for (const each of ["plc", "ozone"]) await su("postgres", `CREATE DATABASE ${each} OWNER ${each}`);
  const port = await portOf(what, 5432);
  const connection = { hostname: "127.0.0.1", port, database: "unset", tls: false } as const;
  return {
    su,
    connection,
    migrate: async () => {
      const code = await runCommand({
        connection: { ...connection, username: "migrator", password: PASSWORDS.migrator },
        ...MIGRATIONS,
        checkQueryFiles: false,
        log: createMigrateLogger({ service: "migrate", commit: "a".repeat(40), env: "test" }),
        passwordsDir: local,
      });
      expect(code).toBe(0);
    },
    /** Every right and role, to compare the restored server with the first. */
    rights: () =>
      su(
        "unset",
        `SELECT 'relation', c.oid::regclass::text, nullif(relacl, acldefault(CASE relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", relowner))::text FROM pg_class c WHERE relnamespace::regnamespace::text !~ '^(pg_|inf)'
         UNION ALL SELECT 'function', oid::regprocedure::text, proacl::text FROM pg_proc WHERE proacl IS NOT NULL
         UNION ALL SELECT 'schema', nspname, nspacl::text FROM pg_namespace WHERE nspname !~ '^(pg_|inf)'
         UNION ALL SELECT 'default', defaclobjtype::text, defaclacl::text FROM pg_default_acl
         UNION ALL SELECT 'column', attrelid::regclass || '.' || attname, attacl::text FROM pg_attribute WHERE attacl IS NOT NULL
         UNION ALL SELECT 'database', datname, (SELECT array_agg(each::text ORDER BY each::text) FROM unnest(datacl) each)::text FROM pg_database WHERE datname = 'unset'
         UNION ALL SELECT 'role', rolname, concat(rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolconnlimit, rolconfig::text) FROM pg_roles
          WHERE rolname !~ '^(pg_|postgres|migrator)' ORDER BY 1, 2`,
      ),
  };
}

/** One of the pods' containers: a script of the backup, with the volumes it has there. */
async function pod(postgresAt: string, of: string, mounts: string[], command: string[], env: string[] = []) {
  return await docker([
    ...[
      "run",
      "--rm",
      "--read-only",
      "--tmpfs",
      "/tmp",
      "-v",
      `${scripts}:/backup:ro`,
      "-v",
      `${name}-keys:/run/secrets:ro`,
    ],
    ...["postgres-rw", "plc-db-rw", "ozone-db-rw"].flatMap((host) => ["--add-host", `${host}:${postgresAt}`]),
    ...["--add-host", `rustfs-backup:${await addressOf("store")}`],
    ...["-e", "PG_HOST=postgres-rw", "-e", "PG_DATABASE=unset"],
    ...["-e", "RESTIC_REPOSITORY=s3:http://rustfs-backup:9000/unset-backups"],
    ...env.flatMap((each) => ["-e", each]),
    ...mounts.flatMap((each) => ["-v", `${name}-${each}`]),
    ...["--entrypoint", command[0] ?? "", of, ...command.slice(1)],
  ]);
}
const sh = (script: string, ...args: string[]) => ["/bin/sh", `/backup/${script}`, ...args];
const bash = (script: string, ...args: string[]) => ["/bin/bash", `/backup/${script}`, ...args];
const save = (target: string, ...paths: string[]) => sh("restic.sh", "save", target, ...paths);
/** What choose.sh answers, as ../restore.sh hands it to the other pods. */
const chosen = (said: string) => ({
  set: `RESTORE_SET=${/^set (.+)$/m.exec(said)?.[1] ?? ""}`,
  deletions: `RESTORE_DELETIONS=${/^deletions (.+)$/m.exec(said)?.[1] ?? ""}`,
});
/** As app/backup.yaml has it: the copies have the databases, and the volume everything else. */
const NO_DATABASES = [".sqlite", ".db"].flatMap((end) =>
  ["", "-wal", "-shm", "-journal"].flatMap((beside) => ["--exclude", `/data/pds/**/*${end}${beside}`]),
);

let directory: Awaited<ReturnType<typeof startDirectory>>;
let first: Awaited<ReturnType<typeof startPostgres>>;
let second: Awaited<ReturnType<typeof startPostgres>>;

const PDS_SECRETS = {
  PDS_JWT_SECRET: random(),
  PDS_ADMIN_PASSWORD: random(),
  PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX: `7f${randomBytes(31).toString("hex")}`,
};
async function startPds(what: string, data: string) {
  const settings = {
    PDS_HOSTNAME: "pds.test",
    PDS_SERVICE_HANDLE_DOMAINS: ".pds.test",
    PDS_PORT: "2583",
    PDS_DATA_DIRECTORY: "/home/node",
    PDS_BLOBSTORE_DISK_LOCATION: "/home/node/blocks",
    PDS_DID_PLC_URL: `http://host.docker.internal:${directory.port}`,
    PDS_DEV_MODE: "true",
    PDS_INVITE_REQUIRED: "false",
    PDS_RATE_LIMITS_ENABLED: "false",
    PDS_CRAWLERS: "",
    ...PDS_SECRETS,
  };
  containers.add(`${name}-${what}`);
  await docker(
    [
      "run",
      "--detach",
      "--name",
      `${name}-${what}`,
      "-p",
      "127.0.0.1:0:2583",
      "-v",
      `${data}:/home/node`,
      "--add-host",
      "host.docker.internal:host-gateway",
      "--env-file",
      "/dev/stdin",
      await imageOf("pds"),
    ],
    Object.entries(settings)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
  );
  const at = `http://127.0.0.1:${await portOf(what, 2583)}/xrpc`;
  await until(what, async () => (await fetch(`${at}/_health`)).ok);
  const call = async (method: string, init: RequestInit = {}) => {
    const answer = await fetch(`${at}/${method}`, init);
    if (!answer.ok) throw new Error(`${method}: ${answer.status} ${await answer.text()}`);
    return answer;
  };
  const post = async <T>(method: string, body: unknown, token?: string) =>
    (await (
      await call(method, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(body),
      })
    ).json()) as T;
  return { call, post };
}
type Account = {
  did: string;
  handle: string;
  accessJwt: string;
  refreshJwt: string;
  password: string;
  picture: Uint8Array;
  cid: string;
};

beforeAll(async () => {
  directory = await startDirectory((endpoint) => endpoint);
  await volume("keys");
  // In a container, since the openssl of macOS writes certificates that OpenSSL refuses.
  const key = "-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes";
  await docker(
    ["run", "--rm", "-i", "-v", `${name}-keys:/to`, "-w", "/to", "--entrypoint", "sh", POSTGRES, "-e"],
    `openssl req -x509 ${key} -keyout /tmp/ca.key -out data-ca.crt -subj /CN=check-ca -days 2
     printf 'subjectAltName=DNS:postgres-rw,DNS:plc-db-rw,DNS:ozone-db-rw\\nbasicConstraints=CA:FALSE\\n' > /tmp/ext
     openssl req ${key} -keyout tls.key -out /tmp/csr -subj /CN=postgres-rw
     openssl x509 -req -in /tmp/csr -CA data-ca.crt -CAkey /tmp/ca.key -set_serial 1 -days 2 -extfile /tmp/ext -out tls.crt`,
  );
  for (const role of ["backend_auth", "door", "indexer"]) await Bun.write(join(local, `pg_${role}_password`), random());
  await Bun.write(join(local, "pg_backend_password"), PASSWORDS.backend);
  await Bun.write(join(local, "pg_plugin_operator_password"), "");
  await Bun.write(join(local, "pg_deletion_reader_password"), PASSWORDS.reader);
  await fill(`${name}-keys`, {
    pg_migrator_password: PASSWORDS.migrator,
    pg_plc_password: PASSWORDS.plc,
    pg_ozone_password: PASSWORDS.ozone,
    pg_deletion_reader_password: PASSWORDS.reader,
    rustfs_backup_access_key: `k3s${randomBytes(8).toString("hex")}`,
    rustfs_backup_secret_key: random(),
    backup_writer_access_key: `k3s${randomBytes(8).toString("hex")}`,
    backup_writer_secret_key: random(),
    backup_password: random(),
  });
  await start("store", [
    ...[
      "-v",
      `${name}-keys:/run/secrets:ro`,
      "-v",
      `${await volume("store")}:/data`,
      "-v",
      `${staging}/buckets.json:/etc/rustfs/bootstrap/buckets.json:ro`,
    ],
    ...[
      "-v",
      `${root}deploy/services/rustfs/bootstrap/public-access-block.json:/etc/rustfs/bootstrap/public-access-block.json:ro`,
    ],
    ...["-v", `${root}deploy/services/rustfs/healthcheck.sh:/healthcheck.sh:ro`],
    ...[
      "RUSTFS_ACCESS_KEY_FILE=/run/secrets/rustfs_backup_access_key",
      "RUSTFS_SECRET_KEY_FILE=/run/secrets/rustfs_backup_secret_key",
      "RUSTFS_ADDRESS=:9000",
      "RUSTFS_REGION=us-east-1",
      "RUSTFS_CONSOLE_ENABLE=false",
      "RUSTFS_OBS_LOG_DIRECTORY=",
      "RUSTFS_VOLUMES=/data",
      "RUSTFS_BOOTSTRAP_ENDPOINT=http://127.0.0.1:9000",
      "RUSTFS_BUCKET=unset-backups",
    ].flatMap((each) => ["-e", each]),
    RUSTFS,
  ]);
  await until("the store", () => docker(["exec", `${name}-store`, "sh", "/healthcheck.sh"]).then(() => true));
  [first, second] = await Promise.all([startPostgres("first"), startPostgres("second")]);
}, 300_000);

afterAll(async () => {
  const removed = await Promise.allSettled([...containers].map((each) => docker(["rm", "--force", "--volumes", each])));
  removed.push(...(await Promise.allSettled([...volumes].map((each) => docker(["volume", "rm", each])))));
  for (const each of removed) if (each.status === "rejected") took.push(`not removed: ${String(each.reason)}`);
  await directory?.stop();
  rmSync(local, { recursive: true, force: true });
  process.stdout.write(`${took.join("\n")}\n`);
}, 120_000);

test("what is restored from the store alone is what was saved, and who left since is deleted again", async () => {
  await first.migrate();
  for (const [did, who] of [
    [ALICE, "Alice"],
    [BOB, "Bob"],
    [CARA, "Cara"],
  ] as const)
    await first.su(
      "unset",
      `INSERT INTO auth."user" (name, email, "emailVerified") VALUES ('${who}', '${Bun.SHA256.hash(did, "hex")}@did.invalid', false);
      INSERT INTO auth.account ("accountId", "providerId", "userId", "updatedAt") SELECT '${did}', 'atproto', id, now() FROM auth."user" WHERE name = '${who}';
      INSERT INTO app.oauth_session (did, sealed, client_kid, updated_at) VALUES ('${did}', 's1.k1.x', 'k1', now());
      INSERT INTO auth."session" ("expiresAt", token, "updatedAt", "userId", did) SELECT now() + interval '1 day', 'token-${who}', now(), id, '${did}' FROM auth."user" WHERE name = '${who}';
      INSERT INTO appview.record (did, collection, rkey, cid, rev, value) VALUES ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{}')`,
    );
  const backendOf = (server: typeof first) =>
    createPool({
      connection: { ...server.connection, username: "backend", password: PASSWORDS.backend },
      service: "check",
      max: 2,
      connectTimeoutS: 5,
      log: { warn: () => undefined },
    });
  const before = backendOf(first);
  await eraseRows(before, { did: CARA as never });
  for (const each of ["plc", "ozone"])
    await first.su(
      each,
      `SET ROLE ${each}; CREATE TABLE kept (id serial PRIMARY KEY, body text NOT NULL); INSERT INTO kept (body) SELECT 'row ' || n FROM generate_series(1, 5000) n`,
    );

  // A PDS with accounts and pictures, which goes on writing while it is copied.
  const pds = await startPds("pds", await volume("pds"));
  const accounts: Account[] = [];
  for (let n = 0; n < 8; n += 1) {
    const password = randomBytes(16).toString("hex");
    const made = await pds.post<{ did: string; handle: string; accessJwt: string; refreshJwt: string }>(
      "com.atproto.server.createAccount",
      { handle: `member-${n}.pds.test`, email: `m${n}@example.invalid`, password },
    );
    const picture = new Uint8Array(Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), randomBytes(200_000)]));
    const { blob } = (await (
      await pds.call("com.atproto.repo.uploadBlob", {
        method: "POST",
        headers: { "content-type": "image/png", authorization: `Bearer ${made.accessJwt}` },
        body: picture,
      })
    ).json()) as { blob: { ref: { $link: string } } };
    await pds.post(
      "com.atproto.repo.createRecord",
      {
        repo: made.did,
        collection: "test.unset.picture",
        rkey: "first",
        record: { $type: "test.unset.picture", blob },
      },
      made.accessJwt,
    );
    accounts.push({ ...made, password, picture, cid: blob.ref.$link });
  }
  let writing = true;
  let written = 0;
  const writer = (async () => {
    while (writing) {
      const { did, accessJwt } = accounts[written % accounts.length] as Account;
      await pds.post(
        "com.atproto.repo.createRecord",
        { repo: did, collection: "test.unset.note", record: { $type: "test.unset.note", n: written } },
        accessJwt,
      );
      written += 1;
    }
  })();

  const firstAt = await addressOf("first");
  for (const each of ["dumps", "copies", "list", "list2", "dumps2", "pds2", "small"]) await volume(each);
  await docker([
    "run",
    "--rm",
    "-v",
    `${staging}:/etc/unset-backup:ro`,
    "-v",
    `${name}-keys:/run/secrets:ro`,
    "--add-host",
    `rustfs-backup:${await addressOf("store")}`,
    "--entrypoint",
    "sh",
    RUSTFS,
    "/etc/unset-backup/account.sh",
  ]);
  await pod(firstAt, RESTIC, [], sh("restic.sh", "once"));
  // Again, as each deployment does it.
  await pod(firstAt, RESTIC, [], sh("restic.sh", "once"));
  await timed("dump of the databases", () => pod(firstAt, POSTGRES, ["dumps:/data/dumps"], bash("dump.sh")));
  await timed("save of the dumps", () =>
    pod(firstAt, RESTIC, ["dumps:/data/dumps:ro"], save("databases", "/data/dumps")),
  );
  const whileCopied = written;
  await timed("copy of the PDS's databases", () =>
    pod(
      firstAt,
      BUN,
      ["pds:/volume", "copies:/copies"],
      ["bun", "--no-env-file", "/backup/copy-sqlite.ts", "/volume", "/copies"],
    ),
  );
  expect(written).toBeGreaterThan(whileCopied);
  await timed("save of the PDS", () =>
    pod(
      firstAt,
      RESTIC,
      ["pds:/data/pds:ro", "copies:/data/sqlite/pds:ro"],
      save("pds", ...NO_DATABASES, "/data/pds", "/data/sqlite/pds"),
    ),
  );
  writing = false;
  await writer;

  // A night in which two targets failed is no set, and nothing can be restored from it.
  const night = () => pod(firstAt, RESTIC, [], sh("prune.sh"));
  await expect(night()).rejects.toThrow("No whole set for over 26 hours");
  const choose = (...env: string[]) => pod(firstAt, RESTIC, [], sh("choose.sh"), env);
  await expect(choose()).rejects.toThrow("No whole set");
  await fill(`${name}-small`, { file: "one" });
  await expect(pod(firstAt, RESTIC, [], save("rustfs", "/data/nothing-here"))).rejects.toThrow("was not saved whole");
  for (const each of ["group-host", "rustfs"])
    await pod(firstAt, RESTIC, [`small:/data/${each}:ro`], save(each, `/data/${each}`));
  await night();
  // Of a lost database: no list of who left since. One of nobody, as a new cluster's, is none either.
  expect(chosen(await choose()).deletions).toBe("RESTORE_DELETIONS=none");
  await fill(`${name}-list`, { dids: "", count: "0\n" });
  const saveList = async () =>
    /^saved deletions ([0-9a-f]{64})$/m.exec(
      await pod(firstAt, RESTIC, ["list:/data/deletions:ro"], save("deletions", "/data/deletions")),
    )?.[1] ?? "";
  const empty = await saveList();
  expect(chosen(await choose()).deletions).toBe("RESTORE_DELETIONS=none");
  // The one just saved is taken by its ID all the same, and one that is not there by none.
  expect(chosen(await choose(`RESTORE_DELETIONS=${empty}`)).deletions).toBe(`RESTORE_DELETIONS=${empty}`);
  await expect(choose(`RESTORE_DELETIONS=${"a".repeat(64)}`)).rejects.toThrow("not in the store");
  // The store cannot be read: that is no answer.
  await expect(choose("RESTIC_REPOSITORY=s3:http://rustfs-backup:9000/no-such")).rejects.toThrow();

  // Alice leaves after the backup, and an operator takes the list, as the hourly job does when it is on.
  const rightsBefore = await first.rights();
  await eraseRows(before, { did: ALICE as never });
  await first.su("unset", `DELETE FROM auth."user" WHERE name = 'Alice'`);
  await pod(firstAt, POSTGRES, ["list:/data/deletions"], bash("deletions.sh"));
  const list = await saveList();
  await before.close();
  await night();
  await expect(pod(firstAt, RESTIC, [], sh("prune.sh"), ["BACKUP_STORE_BYTES=1000"])).rejects.toThrow(
    "give it more room",
  );
  const take = chosen(await choose(`RESTORE_DELETIONS=${list}`));
  expect(take).toEqual(chosen(await choose()));
  expect(take.set).toMatch(/=[0-9a-f]{64}$/);
  expect(take.deletions).toMatch(/=[0-9a-f]{64}$/);
  // Each database is in the snapshot once, as its copy.
  const saved = await pod(firstAt, RESTIC, [], sh("restic.sh", "ls", "latest", "--tag", "pds"));
  expect(saved).toContain("/data/sqlite/pds/account.sqlite");
  expect(saved).not.toMatch(/^\/data\/pds\/.*\.sqlite/m);

  // Everything of the first is gone.
  await docker(["rm", "--force", "--volumes", `${name}-first`]);
  await docker(["rm", "--force", "--volumes", `${name}-pds`]);
  await docker(["volume", "rm", `${name}-pds`, `${name}-dumps`, `${name}-copies`, `${name}-list`]);

  const secondAt = await addressOf("second");
  await timed("restore of the databases", async () => {
    await pod(secondAt, RESTIC, ["dumps2:/data/dumps"], sh("find.sh", "databases", "/data/dumps", "/data/dumps"), [
      ...[take.set, "RESTORE_ONLY=plc.*"],
    ]);
    expect(await pod(secondAt, BUN, ["dumps2:/data/dumps"], ["ls", "/data/dumps"])).toBe("plc.dump");
    await pod(secondAt, RESTIC, ["dumps2:/data/dumps"], sh("find.sh", "databases", "/data/dumps", "/data/dumps"), [
      take.set,
    ]);
    await pod(
      secondAt,
      RESTIC,
      ["list2:/data/deletions"],
      sh("find.sh", "deletions", "/data/deletions", "/data/deletions"),
      [take.deletions],
    );
    const load = (env: string[], dumps = "dumps2", list = "list2") =>
      pod(secondAt, POSTGRES, [`${dumps}:/data/dumps:ro`, `${list}:/data/deletions:ro`], bash("load.sh", "unset"), env);
    // Without a word on the list, or with one cut short, nothing is loaded.
    await expect(load(["RESTORE_DATABASE=unset"])).rejects.toThrow("RESTORE_DELETIONS");
    await volume("short");
    await fill(`${name}-short`, { dids: "", count: "1" });
    await expect(load(["RESTORE_DATABASE=unset", take.deletions], "dumps2", "short")).rejects.toThrow("not whole");
    // Nor from a dump that ends early.
    await volume("torn");
    await docker([
      ...[
        "run",
        "--rm",
        "-v",
        `${name}-dumps2:/from:ro`,
        "-v",
        `${name}-torn:/to`,
        "--entrypoint",
        "sh",
        POSTGRES,
        "-c",
      ],
      "cp /from/unset.globals.sql /to/ && head -c $(($(stat -c %s /from/unset.dump) * 9 / 10)) /from/unset.dump > /to/unset.dump",
    ]);
    await expect(load(["RESTORE_DATABASE=unset", take.deletions], "torn")).rejects.toThrow();
    expect(await second.su("unset", "SELECT count(*) FROM pg_namespace WHERE nspname = 'app'")).toBe("0");
    for (const each of ["unset", "plc", "ozone"]) {
      const said = await pod(
        secondAt,
        POSTGRES,
        ["dumps2:/data/dumps:ro", "list2:/data/deletions:ro"],
        bash("load.sh", each),
        [`RESTORE_DATABASE=${each}`, take.deletions],
      );
      took.push(said);
    }
  });
  // As the Job does next: the session Bob had at the backup is over.
  expect(await second.su("unset", "SELECT count(*) FROM auth.session")).not.toBe("0");
  const owner = await connect({ ...second.connection, username: "migrator", password: PASSWORDS.migrator }, "check");
  if (owner === null) throw new Error("no connection");
  await endAccess(owner);
  await owner.close();
  expect(await second.su("unset", "SELECT count(*) FROM auth.session")).toBe("0");
  // And last: no plugin runs until it is approved again.
  await Bun.write(join(local, "migrator"), PASSWORDS.migrator);
  const hold = await $`bun --no-env-file ${join(root, "packages/db/src/plugin-restore-cli.ts")}`
    .cwd(root)
    .env({
      ...{ PATH: process.env.PATH ?? "", UNSET_ENV: "test", UNSET_COMMIT: "a".repeat(40) },
      ...{ PG_HOST: "127.0.0.1", PG_PORT: String(second.connection.port), PG_DATABASE: "unset", PG_USER: "migrator" },
      ...{ PG_PASSWORD_FILE: join(local, "migrator"), PG_SSLMODE: "disable" },
    })
    .quiet();
  expect(hold.exitCode).toBe(0);
  expect(await second.su("unset", "SELECT count(*) FROM app.plugin_restore")).toBe("1");
  await second.migrate();
  await timed("restore of the PDS", async () => {
    await pod(secondAt, RESTIC, ["pds2:/volume"], sh("empty.sh"));
    await pod(
      secondAt,
      RESTIC,
      ["pds2:/volume"],
      sh("find.sh", "pds", "/data/pds", "/volume", "/data/sqlite/pds", "/volume"),
      [take.set],
    );
    const end = (service: string) => ["bun", "--no-env-file", "/backup/end-sessions.ts", "/volume", service];
    await expect(pod(secondAt, BUN, ["pds2:/volume"], end("group-host"))).rejects.toThrow("other tables");
    took.push(await pod(secondAt, BUN, ["pds2:/volume"], end("pds")));
  });

  expect(await second.rights()).toBe(rightsBefore);
  for (const each of ["plc", "ozone"]) expect(await second.su(each, "SELECT count(*) FROM kept")).toBe("5000");
  expect(await second.su("unset", `SELECT name FROM auth."user" WHERE name IN ('Alice', 'Bob') ORDER BY 1`)).toBe(
    "Alice\nBob",
  );
  // Alice's account came back with the backup, on its way out: nobody signs in to it, and the API's retry deletes it.
  expect(await second.su("unset", "SELECT did, state FROM app.account_leaving ORDER BY did")).toBe(
    `${ALICE}|going\n${CARA}|gone`,
  );
  expect(await second.su("unset", "SELECT did FROM app.erasure_pending WHERE next_at <= now()")).toBe(ALICE);
  const after = backendOf(second);
  await eraseRows(after, { did: ALICE as never });
  await after.close();
  expect(await second.su("unset", "SELECT did FROM appview.record ORDER BY did")).toBe(BOB);
  // Asked again, neither takes the place of what is there.
  await expect(
    pod(secondAt, POSTGRES, ["dumps2:/data/dumps:ro", "list2:/data/deletions:ro"], bash("load.sh", "unset"), [
      ...["RESTORE_DATABASE=unset", take.deletions],
    ]),
  ).rejects.toThrow("is not empty");
  await expect(pod(secondAt, RESTIC, ["pds2:/volume"], sh("empty.sh"))).rejects.toThrow("is not empty");

  const restored = await timed("start of the restored PDS", () => startPds("pds2", `${name}-pds2`));
  let notes = 0;
  for (const { did, handle, password, picture, cid, refreshJwt } of accounts) {
    // The session of before the backup is over, and the password still opens a new one.
    await expect(restored.post("com.atproto.server.refreshSession", undefined, refreshJwt)).rejects.toThrow("Token");
    await restored.post("com.atproto.server.createSession", { identifier: handle, password });
    const blob = await restored.call(`com.atproto.sync.getBlob?did=${did}&cid=${cid}`);
    expect(Bun.SHA256.hash(await blob.arrayBuffer(), "hex")).toBe(Bun.SHA256.hash(picture, "hex"));
    const { records } = (await (
      await restored.call(`com.atproto.repo.listRecords?repo=${did}&collection=test.unset.note&limit=100`)
    ).json()) as { records: unknown[] };
    notes += records.length;
    await restored.call(`com.atproto.sync.getRepo?did=${did}`);
  }
  expect(notes).toBeGreaterThan(0);
  took.push(`${notes} notes restored of ${written} written before, during and after the copy`);
}, 600_000);

test("a restored group host of the pinned version has nobody signed in, at its console either", async () => {
  await volume("groups");
  const [member, gone] = ["did:plc:" + "m".repeat(24), "did:web:gone.example%3A8080"];
  const startHost = async () => {
    await start("groups", [
      ...["--platform", "linux/amd64", "-p", "127.0.0.1:0:2600", "-v", `${name}-groups:/data`, "--user", "0"],
      ...["-e", "PORT=2600", "-e", "PUBLIC_URL=https://groups.unset.test", "-e", "HANDLE_DOMAIN=.c.unset.test"],
      ...["-e", "DATA_DIR=/data", "-e", "PLC_URL=http://127.0.0.1:1", "-e", "PDS_CRAWLERS=", "-e", "RATE_LIMITS=off"],
      ...[await imageOf("group-host"), "group-host"],
    ]);
    const at = `http://127.0.0.1:${await portOf("groups", 2600)}/xrpc/_health`;
    await until("the group host", async () => (await fetch(at)).ok);
  };
  const stopHost = async () => {
    await docker(["stop", `${name}-groups`]);
    await docker(["rm", `${name}-groups`]);
  };
  const inside = (script: string) =>
    pod(
      "127.0.0.1",
      BUN,
      ["groups:/volume"],
      [
        ...["bun", "--no-env-file", "-e"],
        `const { Database } = require("bun:sqlite"); const db = new Database("/volume/host.sqlite"); ${script}`,
      ],
    );
  await startHost();
  await stopHost();
  await inside(`
    db.run("INSERT INTO founder (did, admitted_at) VALUES ('${member}', 1)");
    db.run("INSERT INTO space_op (did, space, rev, idx, path) VALUES ('did:web:g', 's', '1', 0, 'org.atgrp.membership/${gone.replace("%3A", ":")}')");
    db.run("INSERT INTO console_logout (did, at) VALUES ('${member}', 5)");
    db.run("INSERT INTO issued_credential (space, did, jti, expires_at) VALUES ('s', '${member}', 'j', 9)");
    db.run("INSERT INTO mcp_grant VALUES ('i', 'did:web:g', '${member}', 'c', 'n', 'a', 1, 'r', 1, 1, 1)");
    db.run("INSERT INTO oauth_token (id, grp, member, client_id, client_auth, scope, dpop_jkt, access_hash, access_expires, refresh_hash, expires_at, created_at) VALUES ('i', 'did:web:g', '${member}', 'c', 'n', 's', 'j', 'a', 1, 'r', 1, 1)");`);
  const from = Date.now();
  const end = ["bun", "--no-env-file", "/backup/end-sessions.ts", "/volume", "group-host"];
  took.push(await pod("127.0.0.1", BUN, ["groups:/volume"], end));
  const left = JSON.parse(
    await inside(`
      const count = (table) => db.query("SELECT count(*) AS n FROM " + table).get().n;
      console.log(JSON.stringify({ grants: count("mcp_grant"), tokens: count("oauth_token"), issued: count("issued_credential"),
        revoked: db.query("SELECT space, jti, expires_at FROM revoked_credential").all(), out: db.query("SELECT did, at FROM console_logout").all() }));`),
  ) as { out: { did: string; at: number }[] };
  // The host believes a console's cookie that was signed after `at`, in milliseconds (console_login.rs, session_of).
  expect(left).toMatchObject({ grants: 0, tokens: 0, issued: 0, revoked: [{ space: "s", jti: "j", expires_at: 9 }] });
  for (const did of [member, gone]) {
    const at = left.out.find((each) => each.did === did)?.at ?? 0;
    expect(at).toBeGreaterThanOrEqual(from - 60_000);
    expect(at).toBeLessThan(from + 600_000);
  }
  // And it starts with what is left.
  await startHost();
  await stopHost();
}, 300_000);
