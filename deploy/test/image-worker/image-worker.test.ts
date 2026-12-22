// Black-box checks of the built converter under staging's limits (compose.yaml here), with Docker: what only the real
// container shows, its memory limit, what its processes can open and what its network reaches. HEALTH_STACK=1 turns it
// on.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testPki } from "../../../packages/server-kit/src/test-pki.ts";

if (process.env.HEALTH_STACK !== "1")
  throw new Error("image-worker.test.ts needs Docker: set HEALTH_STACK=1 (deploy/test/image-worker/compose.yaml)");

const dir = mkdtempSync(join(tmpdir(), "unset-image-worker-"));
const COMPOSE = [
  ...["docker", "compose", "-p", `unset-image-worker-${crypto.randomUUID().slice(0, 8)}`],
  ...["-f", join(import.meta.dir, "compose.yaml")],
];
const flat = await Bun.file(join(import.meta.dir, "../../environments/staging/compose.coolify.yaml")).text();
// `extends` reads all of staging's file, so each setting it requires needs some value, used here or not.
const required = [...flat.matchAll(/\$\{([A-Z_]+):\?/g)].map(([, name]) => [name, "unused"]);
const env = {
  ...process.env,
  ...(Object.fromEntries(required) as Record<string, string>),
  UNSET_COMMIT: "ab".repeat(20),
  PKI_DIR: dir,
};

function run(command: readonly string[], stdin?: string): string {
  const done = Bun.spawnSync([...command], { env, stderr: "pipe", ...(stdin && { stdin: Buffer.from(stdin) }) });
  if (done.exitCode !== 0) throw new Error(`${command.slice(0, 8).join(" ")}: ${done.stderr.toString().slice(-2_000)}`);
  return done.stdout.toString().trim();
}
const inside = (service: "image-worker" | "api", script: string, stdin?: string) =>
  run([...COMPOSE, "exec", "-T", service, "bun", "-e", script], stdin);

/** An AVIF of `width` by `height`, of the kind that takes the most memory to decode: 4:4:4, alpha and 10 bits. */
const heaviest = (width: number, height: number) =>
  run([
    ...["docker", "run", "--rm", "--network", "none", "unset-image-worker-test", "-e"],
    `const { default: sharp } = await import("sharp");
    const create = { width: ${width}, height: ${height}, channels: 4, background: { r: 50, g: 90, b: 130, alpha: 0.5 } };
    const file = await sharp({ create, limitInputPixels: false })
      .avif({ chromaSubsampling: "4:4:4", bitdepth: 10, effort: 1 }).toBuffer();
    console.log(file.toString("base64"));`,
  ]);

beforeAll(() => {
  const pki = testPki("unset-image-worker-pki-");
  pki.ca("server-ca");
  pki.ca("worker-ca");
  pki.leaf("image-worker", "worker-ca", "subjectAltName=DNS:image-worker\nextendedKeyUsage=serverAuth\n");
  pki.leaf("api", "server-ca", "extendedKeyUsage=clientAuth\n");
  // The containers run as other users, so they must be able to read these throwaway files.
  chmodSync(dir, 0o755);
  for (const name of ["server-ca.crt", "worker-ca.crt", "image-worker.crt", "image-worker.key", "api.crt", "api.key"]) {
    writeFileSync(join(dir, name), pki.pem(name));
    chmodSync(join(dir, name), 0o644);
  }
  pki.remove();
  run([...COMPOSE, "up", "-d", "--build", "--wait"]);
}, 10 * 60_000);

afterAll(() => {
  try {
    run([...COMPOSE, "down", "--volumes", "--remove-orphans"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two of the largest, heaviest pictures at once are both converted within the memory limit", () => {
  const answers = inside(
    "api",
    `const tls = { cert: Bun.file("/pki/api.crt"), key: Bun.file("/pki/api.key"), ca: Bun.file("/pki/worker-ca.crt") };
    const body = Buffer.from(await Bun.stdin.text(), "base64");
    const send = () => fetch("https://image-worker:8090/convert", { method: "POST", body, tls }).then((r) => r.status);
    console.log(JSON.stringify(await Promise.all([send(), send()])));`,
    heaviest(6000, 5000),
  );
  expect(JSON.parse(answers)).toEqual([200, 200]);
}, 60_000);

test("another process of the worker's user cannot open the server's memory", () => {
  const answer = inside(
    "image-worker",
    `try { (await import("node:fs")).openSync("/proc/1/mem", "r"); console.log("opened"); }
    catch (cause) { console.log(cause.code); }`,
  );
  expect(answer).toBe("EACCES");
});

test("the worker reaches no address of the Docker host, and can write 64 MB to /tmp", () => {
  const answer = inside(
    "image-worker",
    `const { connect } = await import("node:net");
    const host = await new Promise((done) => {
      const socket = connect({ host: "192.0.2.1", port: 9 });
      socket.setTimeout(2_000, () => done("no answer"));
      socket.on("connect", () => done("connected"));
      socket.on("error", (cause) => done(cause.code));
      socket.on("close", () => {});
    });
    const { blocks, bsize } = (await import("node:fs")).statfsSync("/tmp");
    console.log(JSON.stringify({ host, tmp: blocks * bsize }));
    process.exit();`,
  );
  const { host, tmp } = JSON.parse(answer) as { host: string; tmp: number };
  // A refusal or a connection would be the host answering.
  expect(["EHOSTUNREACH", "ENETUNREACH", "no answer"]).toContain(host);
  expect(tmp).toBe(64 * 1024 * 1024);
});
