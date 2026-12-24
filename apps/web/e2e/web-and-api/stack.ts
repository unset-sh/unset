// Everything the journeys run on, each in a container of its own: Postgres, Valkey, a PDS, Ozone, and this checkout's API
// and built web server. They share the network of the first container, which is on Docker's default bridge, so there every
// name is 127.0.0.1 and edge.ts answers for it over https. No network is made. All of it, the certificate and the
// passwords included, is made for one run and removed after it.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..", "..", "..");
// The API and the PDS refuse what ends in .test, so these end in what no registry has. They exist in this stack alone:
// whoever asks for another name, or for a TXT record, hears from edge.ts that there is none, and nothing goes out.
const HOST = "unset.e2e";
export const ORIGIN = `https://${HOST}`;
export const PDS_HOST = "pds.e2e";
const OZONE_HOST = "ozone.unset.e2e";
const OZONE_DID = `did:web:${OZONE_HOST}`;
const COMMIT = "1".repeat(40);

/** The next call that starts with `call`, "METHOD host/path", waits before it goes on, or before its answer does. */
export type Hold = { readonly call: string; readonly when: "before" | "answered" };
export type Account = { readonly handle: string; readonly did: string; readonly password: string };
type Stack = {
  readonly api: string;
  readonly postgres: string;
  readonly control: string;
  readonly ozone: { readonly url: string; readonly authorization: string };
  readonly accounts: readonly Account[];
  readonly launch: readonly string[];
};
const VARIABLE = "WEB_AND_API_STACK";
/** What the running stack is, in a test. */
export const stack = (): Stack => JSON.parse(process.env[VARIABLE] ?? "null") as Stack;

const docker = (args: readonly string[], input = "") =>
  execFileSync("docker", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1 << 26 }).trim();

/** The image, by digest, that every environment runs `service` from. */
function imageOf(file: string, service: string): string {
  const text = readFileSync(join(ROOT, file), "utf8");
  const image = new RegExp(`^  ${service}:\\n(?: {4,}.*\\n|\\n)*? {4}image: (?:&\\S+ )?(\\S+)`, "m").exec(text)?.[1];
  if (image === undefined) throw new Error(`${file} names no image for ${service}`);
  return image;
}

async function until(what: string, ready: () => Promise<boolean> | boolean) {
  const end = performance.now() + 120_000;
  while (!(await Promise.resolve(ready()).catch(() => false))) {
    if (performance.now() > end) throw new Error(`${what} did not start`);
    await new Promise((next) => setTimeout(next, 100));
  }
}
const inside = (container: string, command: readonly string[]) =>
  spawnSync("docker", ["exec", container, ...command], { stdio: "ignore" }).status === 0;
const answers = (url: string) =>
  fetch(url).then(
    ({ ok }) => ok,
    () => false,
  );

const NAMES = Array.from({ length: 16 }, (_, at) => `member-${at + 1}`);
const LEXICONS = "lexicon-keeper";
const handleOf = (name: string) => `${name}.${PDS_HOST}`;

export default async function start(): Promise<() => void> {
  if (!existsSync(join(ROOT, "apps/web/build/handler.js")))
    throw new Error("no build of web: run `bun run build` first");
  const run = randomBytes(4).toString("hex");
  const name = (part: string) => `unset-web-and-api-${part}-${run}`;
  const folder = mkdtempSync(join(tmpdir(), "web-and-api-"));
  // Some of the images read it as a user of their own. What is in it is worth nothing after this run.
  chmodSync(folder, 0o755);
  const started: string[] = [];
  const logs = join(ROOT, ".agents/artifacts/web-and-api/logs");
  mkdirSync(logs, { recursive: true });
  const stop = () => {
    // What each said, for a journey that fails. The next run writes over it.
    for (const container of started) {
      const { stdout, stderr } = spawnSync("docker", ["logs", container], { encoding: "utf8", maxBuffer: 1 << 28 });
      writeFileSync(join(logs, `${container.split("-").at(-2) ?? container}.log`), `${stdout}${stderr}`);
    }
    if (started.length > 0) docker(["rm", "--force", "--volumes", ...started]);
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    process.env[VARIABLE] = JSON.stringify(await startIn(folder, name, started));
  } catch (cause) {
    for (const container of started) {
      const { stdout, stderr } = spawnSync("docker", ["logs", "--tail", "15", container], { encoding: "utf8" });
      process.stderr.write(`== ${container}\n${stdout}${stderr}\n`);
    }
    stop();
    throw cause;
  }
  return stop;
}

async function startIn(folder: string, name: (part: string) => string, started: string[]): Promise<Stack> {
  const secret = (file: string, value: string) => {
    writeFileSync(join(folder, file), value);
    return `/stack/${file}`;
  };
  const password = randomBytes(24).toString("hex");
  const hosts = [HOST, OZONE_HOST, "plc.e2e", PDS_HOST, ...[LEXICONS, ...NAMES].map(handleOf)];
  const pin = certificate(folder, hosts);

  const container = (part: string, args: readonly string[], env: Record<string, string>, secrets = "") => {
    started.push(name(part));
    const settings = Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
    // From a file, so no secret is on a command line.
    const file = join(folder, `${part}.env`);
    writeFileSync(file, secrets);
    docker(["run", "--detach", "--name", name(part), "--env-file", file, ...settings, ...args]);
  };
  const shared = [`--network=container:${name("edge")}`, "--volume", `${folder}:/stack:ro`];
  const checkout = ["--volume", `${ROOT}:/checkout:ro`];
  const bun = /^FROM (\S+slim\S+)/m.exec(readFileSync(join(ROOT, "apps/api/Dockerfile"), "utf8"))?.[1] ?? "";
  const trust = { NODE_EXTRA_CA_CERTS: "/stack/cert.pem" };

  container(
    "edge",
    [
      ...["--volume", `${folder}:/stack:ro`, ...checkout],
      ...[443, 9000, 2583, 3000].flatMap((port) => ["--publish", `127.0.0.1::${port}`]),
      ...[...hosts, "plc"].flatMap((host) => ["--add-host", `${host}:127.0.0.1`]),
      ...["--dns", "127.0.0.1"],
      ...[bun, "/checkout/apps/web/e2e/web-and-api/edge.ts"],
    ],
    {},
  );
  const portOf = (inner: number) => /:(\d+)$/m.exec(docker(["port", name("edge"), String(inner)]))?.[1] ?? "";
  const pds = `http://127.0.0.1:${portOf(2583)}`;

  // The passwords' files, where the migration reads them (packages/db).
  mkdirSync(join(folder, "roles"));
  for (const role of ["backend", "backend_auth", "door", "indexer"]) secret(`roles/pg_${role}_password`, password);
  secret("password", password);
  const postgres = imageOf("deploy/services/postgres/compose.yaml", "postgres");
  container("postgres", [...shared, postgres], {}, `POSTGRES_PASSWORD=${password}\n`);
  const valkey = /image: (valkey\/valkey:\S+)/.exec(readFileSync(join(ROOT, "compose.yaml"), "utf8"))?.[1] ?? "";
  secret("valkey.conf", `requirepass ${password}\nsave ""\nmaxmemory-policy noeviction\n`);
  container("valkey", [...shared, valkey, "valkey-server", "/stack/valkey.conf"], {});
  container(
    "pds",
    [
      ...shared,
      ...["--entrypoint", "/bin/sh", imageOf("deploy/services/atproto/compose.yaml", "pds"), "-c"],
      // Who publishes the lexicons is known only once that account is made; the PDS then starts again with it.
      "[ -f /home/node/lexicons ] && export PDS_LEXICON_AUTHORITY_DID=$(cat /home/node/lexicons); exec node index.ts",
    ],
    {
      ...trust,
      PDS_HOSTNAME: PDS_HOST,
      PDS_PORT: "2583",
      PDS_DATA_DIRECTORY: "/home/node",
      PDS_BLOBSTORE_DISK_LOCATION: "/home/node/blocks",
      PDS_DID_PLC_URL: "https://plc.e2e",
      // Its guard refuses private addresses, and every name here is one.
      PDS_DISABLE_SSRF_PROTECTION: "true",
      PDS_INVITE_REQUIRED: "false",
      PDS_RATE_LIMITS_ENABLED: "false",
      PDS_CRAWLERS: "",
      PDS_MOD_SERVICE_DID: OZONE_DID,
      PDS_MOD_SERVICE_URL: `https://${OZONE_HOST}`,
      PDS_SPACES_MIGRATION_JITTER_WINDOW_MS: "0",
    },
    [
      `PDS_JWT_SECRET=${randomBytes(16).toString("hex")}`,
      `PDS_ADMIN_PASSWORD=${password}`,
      // Below the curve's order, whatever the rest is.
      `PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX=7f${randomBytes(31).toString("hex")}`,
    ].join("\n"),
  );

  const psql = (text: string) =>
    docker(["exec", "-i", name("postgres"), "psql", "-U", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1"], text);
  await until("Postgres", () => inside(name("postgres"), ["pg_isready", "-h", "127.0.0.1", "-U", "postgres"]));
  psql(`CREATE ROLE migrator LOGIN CREATEROLE PASSWORD '${password}'; ALTER DATABASE postgres OWNER TO migrator;
    CREATE DATABASE ozone OWNER migrator;`);
  const settings = { UNSET_ENV: "test", UNSET_COMMIT: COMMIT };
  const database = {
    PG_HOST: "127.0.0.1",
    PG_DATABASE: "postgres",
    PG_SSLMODE: "disable",
    PG_PASSWORD_FILE: "/stack/password",
  };
  docker([
    ...["run", "--rm", ...shared, ...checkout, "--volume", `${folder}/roles:/run/secrets:ro`],
    ...Object.entries({ ...settings, ...database, PG_USER: "migrator" }).flatMap((each) => ["--env", each.join("=")]),
    ...[bun, "--no-env-file", "/checkout/packages/db/src/migrate-cli.ts"],
  ]);
  // As on a real site: the API refuses a database whose rights are open.
  psql(readFileSync(join(ROOT, "deploy/services/postgres/close-public-rights.sql"), "utf8"));

  await until("the PDS", () => answers(`${pds}/xrpc/_health`));
  const accounts = await membersOf(pds, name("pds"));
  await until("the PDS", () => answers(`${pds}/xrpc/_health`));

  container(
    "ozone",
    [...shared, imageOf("deploy/services/ozone/compose.yaml", "ozone")],
    {
      ...trust,
      OZONE_PORT: "3000",
      OZONE_PUBLIC_URL: `https://${OZONE_HOST}`,
      OZONE_SERVER_DID: OZONE_DID,
      OZONE_ADMIN_DIDS: OZONE_DID,
      OZONE_DB_MIGRATE: "1",
      OZONE_DID_PLC_URL: "https://plc.e2e",
      OZONE_PDS_URL: `https://${PDS_HOST}`,
      OZONE_PDS_DID: `did:web:${PDS_HOST}`,
      OZONE_APPVIEW_URL: `https://${PDS_HOST}`,
      OZONE_APPVIEW_DID: `did:web:${PDS_HOST}`,
      OZONE_DEV_MODE: "true",
    },
    [
      `OZONE_SIGNING_KEY_HEX=7f${randomBytes(31).toString("hex")}`,
      `OZONE_ADMIN_PASSWORD=${password}`,
      `OZONE_DB_POSTGRES_URL=postgresql://migrator:${password}@127.0.0.1:5432/ozone`,
    ].join("\n"),
  );
  const evidence = generateKeyPairSync("x25519");
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key = { ...privateKey.export({ format: "jwk" }), kid: "k1", alg: "ES256", use: "sig" };
  container("api", [...shared, ...checkout, bun, "--no-env-file", "/checkout/apps/api/src/main.ts"], {
    ...trust,
    ...settings,
    ...database,
    UNSET_SERVICE: "backend",
    LISTEN_PORT: "8080",
    WEB_ORIGIN: ORIGIN,
    PG_USER: "backend",
    PG_POOL_MAX: "10",
    PG_AUTH_USER: "backend_auth",
    PG_AUTH_PASSWORD_FILE: "/stack/password",
    BETTER_AUTH_SECRETS_FILE: secret("auth-secrets", `1:${randomBytes(32).toString("hex")}`),
    SEAL_KEYRING_FILE: secret(
      "keyring",
      JSON.stringify({ active: "k1", keys: { k1: randomBytes(32).toString("base64") } }),
    ),
    ATPROTO_OAUTH_KEYSET_FILE: secret("oauth-keyset", JSON.stringify({ keys: [key] })),
    SERVICE_SIGNING_KEY_FILE: secret("service-key", `7f${randomBytes(31).toString("hex")}`),
    PLC_URL: "http://plc:2582/",
    INTERNAL_HOSTS: hosts.join(","),
    IDENTITY_CACHE_TTL_S: "1",
    IDENTITY_ABSENT_TTL_S: "1",
    VALKEY_URL: "redis://127.0.0.1:6379",
    VALKEY_PASSWORD_FILE: "/stack/password",
    VALKEY_QUEUE_URL: "redis://127.0.0.1:6379",
    VALKEY_QUEUE_PASSWORD_FILE: "/stack/password",
    // No journey sends a picture.
    IMAGE_WORKER_URL: "http://127.0.0.1:9",
    OZONE_URL: "http://127.0.0.1:3000",
    OZONE_DID,
    MODERATION_SERVICE_DID: OZONE_DID,
    PICTURE_HASH_LIST: "/checkout/deploy/environments/staging/picture-hash-list.txt",
    EVIDENCE_PUBLIC_KEY: evidence.publicKey.export({ format: "jwk" }).x ?? "",
  });
  container("web", [...shared, ...checkout, "--workdir", "/checkout/apps/web", bun, "--no-env-file", "server.ts"], {
    ...settings,
    UNSET_SERVICE: "web",
    LISTEN_PORT: "3100",
    ORIGIN,
    HTTP_ALLOWED_HOSTS: HOST,
    TRUSTED_PROXY_MODE: "header",
    TRUSTED_PROXY_HEADER: "x-forwarded-for",
    TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
    BACKEND_URL: "http://127.0.0.1:8080",
  });
  await apiAnswers(name("api"));
  await until("web", () => inside(name("web"), ["bun", "-e", healthOf("http://127.0.0.1:3100/health", HOST)]));
  const ozone = `http://127.0.0.1:${portOf(3000)}`;
  await until("Ozone", () => answers(`${ozone}/xrpc/_health`));
  return {
    api: name("api"),
    postgres: name("postgres"),
    control: `http://127.0.0.1:${portOf(9000)}`,
    ozone: { url: ozone, authorization: `Basic ${Buffer.from(`admin:${password}`).toString("base64")}` },
    accounts,
    launch: [
      `--host-resolver-rules=${hosts.map((host) => `MAP ${host} 127.0.0.1:${portOf(443)}`).join(", ")}`,
      `--ignore-certificate-errors-spki-list=${pin}`,
    ],
  };
}

const healthOf = (url: string, host = "127.0.0.1") =>
  `fetch("${url}", { headers: { host: "${host}" } }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))`;
const apiAnswers = (container: string) =>
  until("the API", () => inside(container, ["bun", "-e", healthOf("http://127.0.0.1:8081/health")]));

/** The API's process is gone at once, whatever it was doing, and a new one starts. */
export const killApi = () => void docker(["kill", stack().api]);
export async function startApi() {
  docker(["start", stack().api]);
  await apiAnswers(stack().api);
}

/** A certificate for this run alone, and its key's pin, by which Chromium takes it. */
function certificate(folder: string, hosts: readonly string[]): string {
  const names = hosts.map((host) => `DNS:${host}`).join(",");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${HOST}`],
      ...["-addext", `subjectAltName=${names}`],
      ...["-keyout", join(folder, "key.pem"), "-out", join(folder, "cert.pem")],
    ],
    { stdio: "ignore" },
  );
  const { publicKey } = new X509Certificate(readFileSync(join(folder, "cert.pem")));
  return createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
}

/**
 * The members' accounts, their addresses confirmed as if they had followed the PDS's mail, and one that publishes this
 * checkout's lexicons, from which the PDS learns what unset's sign-in asks for.
 */
async function membersOf(pds: string, container: string): Promise<readonly Account[]> {
  const call = async (method: string, body: unknown, bearer?: string) => {
    const answer = await fetch(`${pds}/xrpc/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(`${method}: ${answer.status} ${await answer.text()}`);
    return (await answer.json()) as { did: string; accessJwt: string };
  };
  const create = async (name: string) => {
    const account = { handle: handleOf(name), password: randomBytes(12).toString("hex") };
    const made = await call("com.atproto.server.createAccount", { ...account, email: `${name}@example.invalid` });
    return { ...account, did: made.did, bearer: made.accessJwt };
  };
  const keeper = await create(LEXICONS);
  const lexicons = join(ROOT, "packages/lexicons/lexicons/sh/unset");
  for (const file of readdirSync(lexicons, { recursive: true, encoding: "utf8" }).filter((each) =>
    each.endsWith(".json"),
  )) {
    const schema = JSON.parse(readFileSync(join(lexicons, file), "utf8")) as { id: string };
    const record = { $type: "com.atproto.lexicon.schema", ...schema };
    const place = { repo: keeper.did, collection: "com.atproto.lexicon.schema", rkey: schema.id };
    await call("com.atproto.repo.putRecord", { ...place, validate: false, record }, keeper.bearer);
  }
  const accounts: Account[] = [];
  for (const name of NAMES) {
    const { handle, did, password } = await create(name);
    accounts.push({ handle, did, password });
  }
  docker(["exec", "-i", container, "sh", "-c", "cat > /home/node/lexicons"], keeper.did);
  docker(["stop", container]);
  docker(["start", container]);
  docker(
    ["exec", "-i", container, "node", "--input-type=module", "-"],
    `import { DatabaseSync } from "node:sqlite";
    new DatabaseSync("/home/node/account.sqlite", { timeout: 5000 }).exec("UPDATE account SET emailConfirmedAt = datetime('now')");`,
  );
  return accounts;
}
