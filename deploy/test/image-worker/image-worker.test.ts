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
  HOST_PORT: String(20_000 + Math.floor(Math.random() * 30_000)),
};

function run(command: readonly string[], stdin?: string): string {
  const done = Bun.spawnSync([...command], { env, stderr: "pipe", ...(stdin && { stdin: Buffer.from(stdin) }) });
  if (done.exitCode !== 0) throw new Error(`${command.slice(0, 8).join(" ")}: ${done.stderr.toString().slice(-2_000)}`);
  return done.stdout.toString().trim();
}
const inside = (service: "image-worker" | "api" | "outside", script: string, stdin?: string) =>
  run([...COMPOSE, "exec", "-T", service, "bun", "-e", script], stdin);

/** A file that `script` writes to stdout as base64, run in the built image with no memory limit. */
const fixture = (script: string) =>
  run([...["docker", "run", "--rm", "--network", "none", "unset-image-worker-test", "-e"], script]);

/** An AVIF at the pixel limit, of the kind that takes the most memory to decode: 4:4:4, alpha and 10 bits. */
const HEAVIEST_AVIF = `const { default: sharp } = await import("sharp");
  const create = { width: 5000, height: 5000, channels: 4, background: { r: 50, g: 90, b: 130, alpha: 0.5 } };
  const file = await sharp({ create }).avif({ chromaSubsampling: "4:4:4", bitdepth: 10, effort: 1 }).toBuffer();
  console.log(file.toString("base64"));`;

/** A detailed 16-bit PNG of 70 megapixels with alpha, within the upload limit: a tile of noise, repeated. */
const DETAILED_PNG = `const { default: sharp } = await import("sharp");
  const [width, height, side] = [10_000, 7_000, 256];
  const tile = Buffer.alloc(side * side * 4);
  for (let i = 0, seed = 7; i < tile.length; i++) {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
    tile[i] = seed >>> 16;
  }
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = tile.subarray((y % side) * side * 4, ((y % side) + 1) * side * 4);
    for (let x = 0; x < width; x += side) row.copy(data, (y * width + x) * 4, 0, Math.min(side, width - x) * 4);
  }
  const image = sharp(data, { raw: { width, height, channels: 4 }, limitInputPixels: false });
  console.log((await image.toColourspace("rgb16").png({ compressionLevel: 3 }).toBuffer()).toString("base64"));`;

/** Sends `picture` twice at once from the API's place and answers the two statuses. */
const twice = (picture: string): number[] =>
  JSON.parse(
    inside(
      "api",
      `const tls = { cert: Bun.file("/pki/api.crt"), key: Bun.file("/pki/api.key"), ca: Bun.file("/pki/worker-ca.crt") };
      const body = Buffer.from(await Bun.stdin.text(), "base64");
      const send = () => fetch("https://image-worker:8090/convert", { method: "POST", body, tls }).then((r) => r.status);
      console.log(JSON.stringify(await Promise.all([send(), send()])));`,
      picture,
    ),
  ) as number[];

/** The worker's memory limits, its peak so far and how many processes were killed for memory, from its cgroup. */
const memory = () =>
  JSON.parse(
    inside(
      "image-worker",
      `const read = async (name) => (await Bun.file("/sys/fs/cgroup/memory." + name).text()).trim();
      const killed = Number(/^oom_kill (\\d+)$/m.exec(await read("events"))[1]);
      console.log(JSON.stringify({ max: Number(await read("max")), swap: Number(await read("swap.max")),
        peak: Number(await read("peak")), killed }));`,
    ),
  ) as { max: number; swap: number; peak: number; killed: number };

const GiB = 1024 ** 3;
/** The room the limit keeps free (apps/image-worker/docs/design.md). */
const expectWithinMemory = () => {
  const { max, swap, peak, killed } = memory();
  expect({ max, swap, killed }).toEqual({ max: GiB, swap: 0, killed: 0 });
  expect(peak).toBeLessThan(0.85 * GiB);
};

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

test("two of the heaviest AVIFs at once are both converted, without swap and within the memory limit", () => {
  expect(twice(fixture(HEAVIEST_AVIF))).toEqual([200, 200]);
  expectWithinMemory();
}, 60_000);

test("two detailed 70 megapixel PNGs at once kill nothing", () => {
  // Each is too detailed to fit a file, and may run out of time on a slow machine: any answer, but nothing killed.
  expect(twice(fixture(DETAILED_PNG))).toHaveLength(2);
  expectWithinMemory();
}, 60_000);

test("another process of the worker's user cannot open the server's memory", () => {
  const answer = inside(
    "image-worker",
    `try { (await import("node:fs")).openSync("/proc/1/mem", "r"); console.log("opened"); }
    catch (cause) { console.log(cause.code); }`,
  );
  expect(answer).toBe("EACCES");
});

test.each(["job.ts", "hash-job.ts"])("nothing that %s starts is left when it ends", (job) => {
  // What a taken-over job could do: it loads as the real one does, starts a process in a session of its own, answers.
  const takenOver = `await import("/app/apps/image-worker/src/${job}");
    let started = 0;
    try {
      const child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(30_000)"], {
        env: {}, detached: true, stdio: ["ignore", "ignore", "ignore"] });
      child.unref();
      started = child.pid;
    } catch {}
    process.send({ started });`;
  const answer = inside(
    "image-worker",
    `const { runChild } = await import("/app/apps/image-worker/src/worker.ts");
    await Bun.write("/tmp/taken-over.ts", ${JSON.stringify(takenOver)});
    const answered = await runChild("/tmp/taken-over.ts", {});
    await Bun.file("/tmp/taken-over.ts").delete();
    await Bun.sleep(500);
    const left = answered?.started > 0 && (await Bun.file("/proc/" + answered.started + "/status").exists());
    console.log(JSON.stringify({ answered: answered !== undefined, left }));
    process.exit();`,
  );
  expect(JSON.parse(answer)).toEqual({ answered: true, left: false });
});

test("the worker's network has no address of the Docker host, unlike one that is not isolated", () => {
  const reach = (from: "outside" | "image-worker" | "api", host: string) =>
    inside(
      from,
      `const { connect } = await import("node:net");
      const socket = connect({ host: "${host}", port: ${env.HOST_PORT} });
      socket.setTimeout(2_000, () => { console.log("no answer"); process.exit(); });
      socket.on("connect", () => { console.log("connected"); process.exit(); });
      socket.on("error", (cause) => { console.log(cause.code); process.exit(); });`,
    );
  // The listener answers from the host's address where the network has one.
  expect(reach("outside", "192.0.2.17")).toBe("connected");
  for (const from of ["image-worker", "api"] as const) {
    expect(["EHOSTUNREACH", "ENETUNREACH", "no answer"]).toContain(reach(from, "192.0.2.1"));
  }
});

test("the worker can write 64 MB to /tmp", () => {
  const answer = inside(
    "image-worker",
    `const { blocks, bsize } = (await import("node:fs")).statfsSync("/tmp"); console.log(blocks * bsize);`,
  );
  expect(Number(answer)).toBe(64 * 1024 * 1024);
});
