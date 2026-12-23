// A member's upload through the built API and the built converter, both under staging's limits, with real Postgres and
// Valkey: whatever part of the screening fails, no draft is kept, and six 30 MB pictures at once keep both within their
// memory. The API runs as a test stack, whose origin is loopback; Ozone alone is a stand-in. The containers share one
// empty network. HEALTH_STACK=1 turns it on; HEALTH_API_IMAGE names an API image to test instead of building one.
//   HEALTH_STACK=1 bun test ./deploy/test/image-worker/uploads.test.ts --timeout 900000
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUN_IMAGE, healthy, IMAGE, inImage, limitsOf, ROOT, run, workerSettings, writePki } from "./support.ts";

if (process.env.HEALTH_STACK !== "1") throw new Error("uploads.test.ts needs Docker: set HEALTH_STACK=1");

const API_IMAGE = process.env.HEALTH_API_IMAGE ?? "unset-health-api:test";
const POSTGRES = "postgres:18@sha256:f5cbc081c25690710f3fc6f4c61a7565382bae01ca0d0f2028a53d7926b85a20";
const VALKEY = "valkey/valkey:9.2.2@sha256:4f4df4329a2987d49cc51196136f523cbba2f8bd331cca23a7d85ca058e2d28d";
const PASSWORD = "local-only-upload-test-password-0123456789";
const OZONE_DID = "did:web:ozone.test";
const MEMBERS = [..."abcdef"].map((letter) => `did:plc:${letter.repeat(24)}`);

const dir = mkdtempSync(join(tmpdir(), "unset-uploads-"));
const NAME = `unset-uploads-${crypto.randomUUID().slice(0, 8)}`;
const name = (part: string) => `${NAME}-${part}`;
const started: string[] = [];
/** Starts a container in the tests' shared, empty network. */
const start = (part: string, ...args: string[]) => {
  run(["docker", "run", "-d", "--name", name(part), "--network", `container:${name("caller")}`, ...args]);
  started.unshift(name(part));
};
const inside = (part: string, script: string, stdin?: string) =>
  run(["docker", "exec", "-i", name(part), "bun", "-e", script], stdin);
const sql = (text: string) =>
  run(["docker", "exec", "-i", name("postgres"), "psql", "-U", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1"], text);
const valkey = (...command: string[]) =>
  run(["docker", "exec", name("valkey"), "valkey-cli", "--no-auth-warning", "-a", PASSWORD, "--raw", ...command]);
const drafts = () =>
  valkey("KEYS", "image-draft*:did:*")
    .split("\n")
    .filter((key) => !key.includes("-day:") && key !== "");

/** Each API is one process; `plain` checks no labels, as a test origin may, and `ozone` asks the stand-in. */
const APIS = { plain: 8100, ozone: 8110 } as const;
let tokens: string[];

/** Puts `script` in the API's place among its callers: `send(api, member)` posts the picture on stdin as that member. */
const asMembers = (picture: string, script: string) =>
  inside(
    "caller",
    `const { picture, tokens, apis } = JSON.parse(await Bun.stdin.text());
    const body = Buffer.from(picture, "base64");
    const tls = { cert: Bun.file("/pki/api.crt"), key: Bun.file("/pki/api.key"), ca: Bun.file("/pki/server-ca.crt") };
    const send = async (api, member) => {
      const headers = { authorization: "Bearer " + tokens[member], "content-type": "application/octet-stream" };
      const answer = await fetch("https://localhost:" + apis[api] + "/me/images", { method: "POST", body, headers, tls });
      const said = await answer.json();
      return answer.status === 201 ? 201 : answer.status + " " + said.code;
    };
    ${script}`,
    JSON.stringify({ picture, tokens, apis: APIS }),
  );
const upload = (picture: string, api: keyof typeof APIS) =>
  asMembers(picture, `console.log(await send(${JSON.stringify(api)}, 0));`);

/** What the Ozone stand-in answers next. */
const ozoneSays = (labels: "clear" | "takedown" | "broken") =>
  inside("caller", `await Bun.write("/tmp/ozone", ${JSON.stringify(labels)})`);

const noise = (sigma: number) =>
  inImage(`const { default: sharp } = await import("sharp");
    const noise = { type: "gaussian", mean: 128, sigma: ${sigma} };
    const small = await sharp({ create: { width: 12, height: 9, channels: 3, noise } }).png().toBuffer();
    console.log((await sharp(small).resize(1200, 900, { kernel: "cubic" }).png().toBuffer()).toString("base64"));`);
let picture: string;
let listed: string;

beforeAll(async () => {
  if (process.env.HEALTH_API_IMAGE === undefined)
    run(["docker", "build", "-t", API_IMAGE, "-f", join(ROOT, "apps/api/Dockerfile"), ROOT]);
  run(["docker", "build", "-t", IMAGE, "-f", join(ROOT, "apps/image-worker/Dockerfile"), ROOT]);
  writePki(dir);
  const secret = (file: string, value: string) => {
    writeFileSync(join(dir, file), value);
    chmodSync(join(dir, file), 0o644);
  };
  secret("password", PASSWORD);
  secret("auth-secrets", `1:${"s".repeat(48)}`);
  secret("keyring", JSON.stringify({ active: "k1", keys: { k1: Buffer.alloc(32, 7).toString("base64") } }));
  secret(
    "migrator.sql",
    `CREATE ROLE migrator LOGIN CREATEROLE PASSWORD '${PASSWORD}'; ALTER DATABASE postgres OWNER TO migrator;`,
  );
  // Ozone's label query, answered as the last ozoneSays asked.
  const ozone = `const labels = [{ src: "${OZONE_DID}", uri: "${MEMBERS[0]}", val: "!takedown", cts: "2026-01-01T00:00:00Z" }];
    Bun.serve({ hostname: "127.0.0.1", port: 8120, fetch: async () => {
      const says = await Bun.file("/tmp/ozone").text();
      return says === "broken" ? new Response("down", { status: 502 }) : Response.json({ labels: says === "takedown" ? labels : [] });
    } });`;
  run([
    ...["docker", "run", "-d", "--init", "--name", name("caller"), "--network", "none", "-v", `${dir}:/pki:ro`],
    ...[BUN_IMAGE, "-e", ozone],
  ]);
  start("worker", ...limitsOf("image-worker"), ...workerSettings(dir), IMAGE);
  start("valkey", VALKEY, "valkey-server", "--requirepass", PASSWORD, "--save", "", "--maxmemory-policy", "noeviction");
  start(
    "postgres",
    ...["-e", `POSTGRES_PASSWORD=${PASSWORD}`, "-v", `${dir}/migrator.sql:/docker-entrypoint-initdb.d/migrator.sql:ro`],
    ...["--health-cmd", "pg_isready -h 127.0.0.1 -U postgres", "--health-interval", "1s", POSTGRES],
  );
  await Promise.all([healthy(name("worker")), healthy(name("postgres"))]);
  const roles = ["backend", "backend_auth", "door", "indexer"];
  const env = (settings: Record<string, string>) =>
    Object.entries({ UNSET_ENV: "test", UNSET_COMMIT: "1".repeat(40), ...settings }).flatMap((each) => [
      "-e",
      each.join("="),
    ]);
  const database = {
    PG_HOST: "127.0.0.1",
    PG_DATABASE: "postgres",
    PG_SSLMODE: "disable",
    PG_PASSWORD_FILE: "/pki/password",
  };
  run([
    ...["docker", "run", "--rm", "--network", `container:${name("caller")}`, "-v", `${dir}:/pki:ro`],
    ...roles.flatMap((role) => ["-v", `${dir}/password:/run/secrets/pg_${role}_password:ro`]),
    ...[...env({ ...database, PG_USER: "migrator" }), API_IMAGE, "/app/packages/db/src/migrate-cli.ts"],
  ]);

  picture = noise(60);
  const other = noise(60);
  // What the list holds is the hash the converter itself gives the picture.
  listed = inside(
    "caller",
    `const tls = { cert: Bun.file("/pki/api.crt"), key: Bun.file("/pki/api.key"), ca: Bun.file("/pki/worker-ca.crt") };
    const body = Buffer.from(await Bun.stdin.text(), "base64");
    const answer = await fetch("https://localhost:8090/convert", { method: "POST", body, tls });
    console.log(answer.headers.get("picture-pdq"));`,
    other,
  );
  expect(listed).toMatch(/^[0-9a-f]{64}$/);
  secret("hash-list", `${listed} test-list\n`);
  listed = other;
  const { x } = generateKeyPairSync("x25519").publicKey.export({ format: "jwk" });
  const settings = {
    ...database,
    ...{ UNSET_SERVICE: "backend", WEB_ORIGIN: "http://127.0.0.1:5173", PG_USER: "backend", PG_POOL_MAX: "10" },
    ...{ PG_AUTH_USER: "backend_auth", PG_AUTH_PASSWORD_FILE: "/pki/password" },
    // Postgres decides who may do what; OpenFGA is not there.
    ...{ OPENFGA_URL: "http://127.0.0.1:9", OPENFGA_KEY_FILE: "/pki/password" },
    ...{ OPENFGA_STORE_ID: "01ARZ3NDEKTSV4RRFFQ69G5FAV", OPENFGA_MODEL_ID: "01ARZ3NDEKTSV4RRFFQ69G5FAV" },
    ...{ BETTER_AUTH_SECRETS_FILE: "/pki/auth-secrets", SEAL_KEYRING_FILE: "/pki/keyring" },
    ...{ VALKEY_URL: "redis://127.0.0.1:6379", VALKEY_PASSWORD_FILE: "/pki/password" },
    ...{ VALKEY_QUEUE_URL: "redis://127.0.0.1:6379", VALKEY_QUEUE_PASSWORD_FILE: "/pki/password" },
    ...{ INTERNAL_TLS_CERT_FILE: "/pki/api.crt", INTERNAL_TLS_KEY_FILE: "/pki/api.key" },
    ...{ INTERNAL_TLS_CLIENT_CA_FILE: "/pki/server-ca.crt", IMAGE_WORKER_CA_FILE: "/pki/worker-ca.crt" },
    ...{ IMAGE_WORKER_URL: "https://localhost:8090" },
    ...{ PICTURE_HASH_LIST: "/pki/hash-list", EVIDENCE_PUBLIC_KEY: String(x) },
  };
  // The members' sessions, made by the API's own test support, which its image leaves out. Their grants are not real, and
  // whatever tried one would end the session: the jobs that would are due later, and nobody is a new member.
  const support = "apps/api/src/libs/auth/test-members.ts";
  tokens = JSON.parse(
    run([
      ...["docker", "run", "--rm", "-i", "--network", `container:${name("caller")}`],
      ...["-v", `${join(ROOT, support)}:/app/${support}:ro`, API_IMAGE, "-e"],
      `const { startTestMembers } = await import("/app/${support}");
      const as = (username) => ({ hostname: "127.0.0.1", port: 5432, database: "postgres", username, password: "${PASSWORD}", tls: false });
      const admin = new Bun.SQL(as("postgres"));
      const postgres = { connectionAs: async (_, role) => as(role), sql: (_, text) => admin.unsafe(text) };
      const members = await startTestMembers(postgres, "postgres", "http://127.0.0.1:5173");
      const tokens = [];
      for (const did of ${JSON.stringify(MEMBERS)}) tokens.push(await members.signIn(did));
      console.log(JSON.stringify(tokens));
      process.exit();`,
    ]),
  ) as string[];
  sql(
    MEMBERS.map(
      (did) =>
        `INSERT INTO app.graph_due (did, due_at) VALUES ('${did}', now() + interval '1 hour');
        INSERT INTO appview.page_change (did, due_at) VALUES ('${did}', now() + interval '1 hour');
        INSERT INTO app.member_trust (did, state, lifts_at) VALUES ('${did}', 'lifted', now());`,
    ).join("\n"),
  );
  for (const [api, port] of Object.entries(APIS)) {
    const ports = { LISTEN_PORT: String(port), PROBE_PORT: String(port + 1), PLUGIN_CALLS_PORT: String(port + 2) };
    const labels = api === "ozone" ? { OZONE_URL: "http://127.0.0.1:8120", OZONE_DID } : {};
    start(api, ...limitsOf("api"), "-v", `${dir}:/pki:ro`, ...env({ ...settings, ...ports, ...labels }), API_IMAGE);
    await healthy(name(api));
  }
}, 15 * 60_000);

afterAll(() => {
  try {
    run(["docker", "rm", "-f", "-v", ...started, name("caller")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

beforeEach(() => {
  valkey("FLUSHALL");
});

test("a picture that passes the check and the screen becomes a draft", () => {
  ozoneSays("clear");
  expect(upload(picture, "ozone")).toBe("201");
  expect(drafts()).not.toEqual([]);
}, 60_000);

test("a picture is not kept when the label check refuses it, cannot answer or is away", () => {
  ozoneSays("takedown");
  expect(upload(picture, "ozone")).toBe("422 refused");
  ozoneSays("broken");
  expect(upload(picture, "ozone")).toStartWith("503 ");
  expect(drafts()).toEqual([]);
}, 60_000);

test("a picture on the known-abuse list is not kept, also when its evidence cannot be", () => {
  const packages = () => sql("SELECT count(*) FROM evidence.package");
  expect(upload(listed, "plain")).toBe("422 refused");
  expect(packages()).toBe("1");
  sql("REVOKE INSERT ON evidence.package FROM backend");
  try {
    expect(upload(listed, "plain")).toBe("422 refused");
  } finally {
    sql("GRANT INSERT ON evidence.package TO backend");
  }
  expect(packages()).toBe("1");
  expect(drafts()).toEqual([]);
}, 60_000);

test("a picture is not kept while the converter is away, and is once it is back", async () => {
  run(["docker", "stop", name("worker")]);
  try {
    expect(upload(picture, "plain")).toStartWith("503 ");
    expect(drafts()).toEqual([]);
  } finally {
    run(["docker", "start", name("worker")]);
  }
  await healthy(name("worker"));
  expect(upload(picture, "plain")).toBe("201");
}, 120_000);

/** A container's memory limit, its peak so far and how many of its processes were killed for memory, from its cgroup. */
const memory = (part: string) =>
  JSON.parse(
    inside(
      part,
      `const read = async (name) => (await Bun.file("/sys/fs/cgroup/memory." + name).text()).trim();
      const killed = Number(/^oom_kill (\\d+)$/m.exec(await read("events"))[1]);
      console.log(JSON.stringify({ max: Number(await read("max")), peak: Number(await read("peak")), killed }));`,
    ),
  ) as { max: number; peak: number; killed: number };

test("six members' 30 MB pictures, sent at once until each is a draft, keep the API and the converter within their memory", () => {
  // A 70 megapixel JPEG of noise, in the best quality an upload has room for.
  const large = inImage(`const { default: sharp } = await import("sharp");
    const noise = { type: "gaussian", mean: 128, sigma: 40 };
    const tile = await sharp({ create: { width: 1000, height: 1000, channels: 3, noise } }).png().toBuffer();
    const create = { width: 10_000, height: 7_000, channels: 3, background: "teal" };
    const plain = await sharp({ create }).composite([{ input: tile, tile: true }]).raw().toBuffer();
    let whole;
    for (let quality = 90; whole === undefined || whole.length > 30_000_000; quality -= 3)
      whole = await sharp(plain, { raw: create }).jpeg({ quality }).toBuffer();
    console.log(whole.toString("base64"));`);
  const said = JSON.parse(
    asMembers(
      large,
      `const answers = [];
      await Promise.all(tokens.map(async (_, member) => {
        for (const until = Date.now() + 300_000; Date.now() < until; await Bun.sleep(1_000)) {
          const answer = await send("plain", member);
          answers.push(answer);
          if (answer === 201) return;
        }
      }));
      console.log(JSON.stringify({ bytes: body.length, answers }));`,
    ),
  ) as { bytes: number; answers: (number | string)[] };
  expect(said.bytes).toBeGreaterThan(27_000_000);
  expect(said.answers.filter((answer) => answer !== "503 busy")).toEqual([201, 201, 201, 201, 201, 201]);
  for (const part of ["plain", "worker"]) {
    const { max, peak, killed } = memory(part);
    // Printed, as what the limits are chosen by (apps/image-worker/docs/design.md).
    process.stdout.write(
      `${part === "plain" ? "api" : "converter"}: peak ${Math.round(peak / 1e6)} MB of ${Math.round(max / 1e6)}\n`,
    );
    expect({ part, max, killed }).toEqual({ part, max: 1024 ** 3, killed: 0 });
    expect(peak).toBeLessThan(0.85 * max);
  }
}, 600_000);
