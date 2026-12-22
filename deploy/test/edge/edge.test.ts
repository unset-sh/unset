// Black-box checks of how staging's Traefik hands visitors to the PDS (compose.yaml here), with Docker and the real PDS:
// one address may guess only a few passwords, no other address or the API is stopped by that, and an address a client
// writes itself never counts. HEALTH_STACK=1 turns it on.
//
// Pangolin sends the PDS's own name here over HTTPS and sets X-Forwarded-For to the visitor. It passes handle names
// through as raw TLS, so there the client writes every header. Both arrive from the connector's address.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.HEALTH_STACK !== "1")
  throw new Error("edge.test.ts needs Docker: set HEALTH_STACK=1 (deploy/test/edge/compose.yaml)");

const PDS = "staging.unset.ac";
const HANDLE = "alice.staging.unset.name";
/** Staging's ranges that a flag or a route names, and compose.yaml's here in their place. */
const RANGES = [
  ["172.21.0.0/16", "198.51.100.0/26"], // connector
  ["10.250.38.32/28", "198.51.100.128/26"], // pds-api
] as const;
const inTestRanges = (text: string) => RANGES.reduce((now, [theirs, ours]) => now.replaceAll(theirs, ours), text);
const PROJECT = `unset-edge-${crypto.randomUUID().slice(0, 8)}`;
const STAGING = join(import.meta.dir, "../../environments/staging");
const dir = mkdtempSync(join(tmpdir(), "unset-edge-"));
const COMPOSE = [
  ...["docker", "compose", "-p", PROJECT],
  ...["-f", join(import.meta.dir, "compose.yaml"), "-f", join(dir, "traefik.json")],
];
const flat = await Bun.file(join(STAGING, "compose.coolify.yaml")).text();
// `extends` reads all of staging's file, so each setting it requires needs some value, used here or not.
const required = [...flat.matchAll(/\$\{([A-Z_]+):\?/g)].map(([, name]) => [name, "unused"]);
const env = { ...process.env, ...(Object.fromEntries(required) as Record<string, string>), EDGE_DIR: dir };

const newSecret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const admin = newSecret();
const password = newSecret();

function run(command: readonly string[], stdin?: string): string {
  const done = Bun.spawnSync([...command], { env, stderr: "pipe", ...(stdin && { stdin: Buffer.from(stdin) }) });
  if (done.exitCode !== 0) throw new Error(`${command.slice(0, 8).join(" ")}: ${done.stderr.toString().slice(-2_000)}`);
  return done.stdout.toString().trim();
}

type Asked = {
  /** The name in the TLS handshake; the Host header follows it unless `host` differs. */
  readonly name: string;
  readonly host?: string | undefined;
  readonly path: string;
  readonly from?: string;
  readonly body?: unknown;
};
/** Sends the requests one after another from inside `place` and answers their statuses, 0 for no answer. */
function statuses(place: "connector" | "api" | "operator", port: number, asked: readonly Asked[]): number[] {
  const script = `const { request } = await import("node:https");
    const { asked, port } = await Bun.stdin.json();
    const out = [];
    for (const { name, host, path, from, body } of asked)
      out.push(await new Promise((done) => {
        const call = request({ host: "traefik", port, servername: name, path, agent: false, rejectUnauthorized: false,
          method: body === undefined ? "GET" : "POST", timeout: 10_000,
          headers: { host: host ?? name, ...(from && { "x-forwarded-for": from }),
            ...(body !== undefined && { "content-type": "application/json" }) } },
          (answer) => { answer.resume(); answer.on("end", () => done(answer.statusCode)); });
        call.on("timeout", () => call.destroy());
        call.on("error", () => done(0));
        call.end(body === undefined ? undefined : JSON.stringify(body));
      }));
    console.log(JSON.stringify(out));`;
  return JSON.parse(
    run([...COMPOSE, "exec", "-T", place, "bun", "-e", script], JSON.stringify({ asked, port })),
  ) as number[];
}
const SIGN_IN = "/xrpc/com.atproto.server.createSession";
const signIn = (secret: string, more: Partial<Asked> = {}): Asked => ({
  name: PDS,
  path: SIGN_IN,
  body: { identifier: HANDLE, password: secret },
  ...more,
});
const times = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
const count = (all: readonly number[], status: number) => all.filter((one) => one === status).length;

beforeAll(async () => {
  for (const [name, value] of Object.entries({ jwt: newSecret(), admin, rotation: newSecret() })) {
    writeFileSync(join(dir, name), value);
    chmodSync(join(dir, name), 0o644);
  }
  chmodSync(dir, 0o755);
  cpSync(join(STAGING, "traefik"), join(dir, "routes"), { recursive: true });
  run([
    ...["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${PDS}`],
    ...["-addext", `subjectAltName=DNS:${PDS},DNS:*.staging.unset.name,DNS:*.staging.unset.ac`],
    ...["-keyout", join(dir, "routes/test.key"), "-out", join(dir, "routes/test.crt")],
  ]);
  chmodSync(join(dir, "routes/test.key"), 0o644);
  const at = "/etc/traefik/dynamic/test";
  writeFileSync(
    join(dir, "routes/test-certificate.yaml"),
    `tls:\n  certificates:\n    - { certFile: ${at}.crt, keyFile: ${at}.key }\n`,
  );
  const { services } = Bun.YAML.parse(flat) as { services: { traefik: { command: string[] } } };
  const command = services.traefik.command
    .filter((flag) => !flag.startsWith("--certificatesresolvers."))
    .map(inTestRanges);
  const routes = join(dir, "routes/pds.yaml");
  writeFileSync(routes, inTestRanges(await Bun.file(routes).text()));
  const plugin = join(import.meta.dir, "../../services/traefik/extension");
  const volumes = [`${join(dir, "routes")}:/etc/traefik/dynamic:ro`, `${plugin}:/plugins-local:ro`];
  writeFileSync(
    join(dir, "traefik.json"),
    `services:\n  traefik:\n    command: !override ${JSON.stringify(command)}\n    volumes: !override ${JSON.stringify(volumes)}\n`,
  );
  run([...COMPOSE, "up", "-d", "--wait"]);
  const operator = (method: string, body: unknown, authorization?: string) =>
    JSON.parse(
      run(
        [
          ...[...COMPOSE, "exec", "-T", "operator", "bun", "-e"],
          `const { url, ...init } = await Bun.stdin.json(); console.log(await (await fetch(url, init)).text());`,
        ],
        JSON.stringify({
          url: `http://pds:2583/xrpc/${method}`,
          method: "POST",
          headers: { "content-type": "application/json", ...(authorization && { authorization }) },
          body: JSON.stringify(body),
        }),
      ),
    ) as { code?: string; did?: string };
  const invite = operator("com.atproto.server.createInviteCode", { useCount: 1 }, `Basic ${btoa(`admin:${admin}`)}`);
  const account = { handle: HANDLE, email: "alice@example.com", password, inviteCode: invite.code };
  if (operator("com.atproto.server.createAccount", account).did === undefined) throw new Error("no test account");
}, 10 * 60_000);

afterAll(() => {
  try {
    run([...COMPOSE, "down", "--volumes", "--remove-orphans"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("password guesses at the PDS", () => {
  test("one address is stopped after a few, and another still signs in", () => {
    const guesses = statuses(
      "connector",
      8444,
      times(60, (i) => signIn(`wrong ${i}`, { from: "203.0.113.1" })),
    );
    expect(guesses[0]).toBe(401);
    expect(count(guesses, 429)).toBeGreaterThanOrEqual(30);
    expect(statuses("connector", 8444, [signIn(password, { from: "203.0.113.1" })])).toEqual([429]);
    expect(statuses("connector", 8444, [signIn(password, { from: "203.0.113.2" })])).toEqual([200]);
  });

  test("the PDS's own sign-in page and every reset route share that limit, however the path is written", () => {
    const from = "203.0.113.3";
    statuses(
      "connector",
      8444,
      times(60, (i) => signIn(`wrong ${i}`, { from })),
    );
    const page = "/@atproto/oauth-provider/~api";
    const paths = [
      `${page}/sign-in`,
      `${page}/reset-password-request`,
      `${page}/reset-password-confirm`,
      "/xrpc/com.atproto.server.requestPasswordReset",
      "/xrpc/com.atproto.server.resetPassword",
      "/xrpc/com.atproto.server.deleteAccount",
      "/XRPC/com.atproto.server.createSession/",
      "//xrpc/com.atproto.server.createSession",
      "/xrpc/com.atproto.server.create%53ession",
    ];
    expect(
      statuses(
        "connector",
        8444,
        paths.map((path) => ({ name: PDS, path, from, body: {} })),
      ),
    ).toEqual(paths.map(() => 429));
    // Reading and an existing session's calls are not password checks.
    const describeServer = { name: PDS, path: "/xrpc/com.atproto.server.describeServer", from };
    expect(
      count(
        statuses(
          "connector",
          8444,
          times(60, () => describeServer),
        ),
        200,
      ),
    ).toBe(60);
  });

  test("an address the client writes itself gains nothing, on either way in", () => {
    // Pangolin's own entry is the last one, even if it kept what the client sent.
    const prefixed = statuses(
      "connector",
      8444,
      times(60, (i) => signIn(`wrong ${i}`, { from: `192.0.2.${i}, 203.0.113.4` })),
    );
    expect(count(prefixed, 429)).toBeGreaterThanOrEqual(30);
    // Through a handle's name the headers are the client's: no password route answers there, for either host.
    const handles = [HANDLE, "bob.staging.unset.ac"];
    const through = handles.flatMap((name) =>
      [undefined, PDS].map((host) => signIn(password, { name, host, from: "192.0.2.1" })),
    );
    for (const status of statuses("connector", 8444, through)) expect([404, 421]).toContain(status);
  });

  test("a handle still proves its identity at its own name", () => {
    expect(statuses("connector", 8444, [{ name: HANDLE, path: "/.well-known/atproto-did" }])).toEqual([200]);
  });

  test.each(["connector", "operator"] as const)(
    "a neighbour that names its own address finds no way past the limit: %s",
    (neighbour) => {
      const guess = [signIn(password, { from: "203.0.113.5" })];
      // The listener that believes the header is on Traefik's loopback; the one without a limit is for the API's network.
      expect(statuses(neighbour, 8445, guess)).toEqual([0]);
      expect(statuses(neighbour, 443, guess)).toEqual([404]);
    },
  );

  test("the API's own calls are never limited", () => {
    const calls = statuses(
      "api",
      443,
      times(100, () => signIn("wrong")),
    );
    expect(count(calls, 401)).toBe(100);
  });
});
