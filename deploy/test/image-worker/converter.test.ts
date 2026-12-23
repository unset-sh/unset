// The built converter alone, under staging's limits and on no network at all: what hostile pictures do to it, what is
// left in what it gives back, and what it holds and can write. A second container shares its empty network and
// stands where the API stands. HEALTH_STACK=1 turns it on.
//   HEALTH_STACK=1 bun test ./deploy/test/image-worker/converter.test.ts --timeout 900000
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUN_IMAGE, healthy, IMAGE, inImage, limitsOf, ROOT, run, workerSettings, writePki } from "./support.ts";

if (process.env.HEALTH_STACK !== "1") throw new Error("converter.test.ts needs Docker: set HEALTH_STACK=1");

const dir = mkdtempSync(join(tmpdir(), "unset-converter-"));
const NAME = `unset-converter-${crypto.randomUUID().slice(0, 8)}`;
const [WORKER, CALLER] = [`${NAME}-worker`, `${NAME}-caller`];
const inside = (container: string, script: string, stdin?: string) =>
  run(["docker", "exec", "-i", container, "bun", "-e", script], stdin);

beforeAll(async () => {
  run(["docker", "build", "-t", IMAGE, "-f", join(ROOT, "apps/image-worker/Dockerfile"), ROOT]);
  writePki(dir);
  run([
    "docker",
    "run",
    "-d",
    "--name",
    WORKER,
    "--network",
    "none",
    ...limitsOf("image-worker"),
    ...workerSettings(dir),
    IMAGE,
  ]);
  await healthy(WORKER);
  run([
    ...["docker", "run", "-d", "--init", "--name", CALLER, "--network", `container:${WORKER}`, "-v", `${dir}:/pki:ro`],
    ...[BUN_IMAGE, "-e", "setInterval(() => {}, 60_000)"],
  ]);
}, 10 * 60_000);

afterAll(() => {
  try {
    run(["docker", "rm", "-f", "-v", CALLER, WORKER]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

type Answer = { readonly name: string; readonly status: number; readonly code?: string; readonly body: string };

const CALL = `const tls = { cert: Bun.file("/pki/api.crt"), key: Bun.file("/pki/api.key"), ca: Bun.file("/pki/worker-ca.crt") };
  const call = (body, more = {}) => fetch("https://localhost:8090/convert", { method: "POST", body, tls, ...more });
  const input = JSON.parse(await Bun.stdin.text());`;

/** Sends each picture (base64, by name), one after another. */
const convert = (pictures: Readonly<Record<string, string>>): Answer[] =>
  JSON.parse(
    inside(
      CALLER,
      `${CALL}
      const answers = [];
      for (const [name, picture] of Object.entries(input)) {
        const answer = await call(Buffer.from(picture, "base64"));
        const body = Buffer.from(await answer.arrayBuffer());
        const code = answer.ok ? undefined : JSON.parse(body.toString()).code;
        answers.push({ name, status: answer.status, code, body: body.toString("base64") });
      }
      console.log(JSON.stringify(answers));`,
      JSON.stringify(pictures),
    ),
  ) as Answer[];
/** Each picture's refusal code, or 200. */
const said = (answers: readonly Answer[]): Record<string, string | number> =>
  Object.fromEntries(answers.map(({ name, status, code }) => [name, code ?? status]));

/** Runs `script`, which puts pictures into `files`, with sharp and a hand-made PNG at hand. */
const pictures = (script: string) =>
  JSON.parse(
    inImage(`const { default: sharp } = await import("sharp");
      const { crc32, deflateSync } = await import("node:zlib");
      const files = {};
      const flat = (width, height) => sharp({ create: { width, height, channels: 3, background: "teal" } });
      const be32 = (value) => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(value); return bytes; };
      const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
        return Buffer.concat([be32(data.length), body, be32(crc32(body))]);
      };
      const png = (width, height, ...chunks) => Buffer.concat([
        Buffer.from("\\x89PNG\\r\\n\\x1a\\n", "latin1"),
        chunk("IHDR", Buffer.concat([be32(width), be32(height), Buffer.from([8, 0, 0, 0, 0])])),
        ...chunks,
        chunk("IEND", Buffer.alloc(0)),
      ]);
      ${script}
      console.log(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, file]) => [name, file.toString("base64")]))));`),
  ) as Record<string, string>;
const FINE = `files.fine = await flat(300, 200).png().toBuffer();`;

/** The running conversions' process ids inside the container. */
const jobs = () =>
  JSON.parse(
    inside(
      WORKER,
      `const { readdirSync, readFileSync } = await import("node:fs");
      const isJob = (id) => {
        try { return readFileSync("/proc/" + id + "/cmdline", "latin1").endsWith("/src/job.ts\\0"); } catch { return false; }
      };
      console.log(JSON.stringify(readdirSync("/proc").filter((id) => /^\\d+$/.test(id) && isJob(id))));`,
    ),
  ) as string[];

async function until(what: string, holds: () => boolean, withinMs: number): Promise<void> {
  for (const end = Date.now() + withinMs; Date.now() < end; await Bun.sleep(50)) if (holds()) return;
  throw new Error(`not within ${withinMs} ms: ${what}`);
}

describe("hostile pictures", () => {
  test("malformed and truncated ones end no process, and the next picture is converted", () => {
    const files = pictures(`
      const noise = sharp({ create: { width: 900, height: 700, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 30 } } });
      for (const format of ["jpeg", "png", "webp", "avif"]) {
        const whole = await noise.clone().toFormat(format).toBuffer();
        files[format + " cut in half"] = whole.subarray(0, Math.floor(whole.length / 2));
        files[format + " cut after its header"] = whole.subarray(0, 40);
        const broken = Buffer.from(whole);
        const third = Math.floor(whole.length / 3);
        broken.fill(0xff, third, third + 2_000);
        files[format + " overwritten"] = broken;
      }
      files["no picture"] = Buffer.from("not a picture at all, only some words");
      ${FINE}`);
    const { fine, ...hostile } = said(convert(files));
    expect(fine).toBe(200);
    expect(Object.keys(hostile)).toHaveLength(13);
    // Damage inside the pixels of a JPEG or WebP can still decode, to a spoilt picture; it must only not end the job.
    const refusals = (name: string) => ["unreadable", "unsupported", ...(name.endsWith("overwritten") ? [200] : [])];
    expect(Object.entries(hostile).filter(([name, code]) => !refusals(name).includes(code))).toEqual([]);
  }, 120_000);

  test("small files that unpack to more than memory holds end no process, and the next picture is converted", () => {
    const files = pictures(`
      const zeros = (megabytes) => deflateSync(Buffer.alloc(megabytes * 1_000_000));
      files["12,000 by 12,000"] = await flat(12_000, 12_000).png().toBuffer();
      files["claims 2,000,000,000 a side"] = png(2_000_000_000, 2_000_000_000, chunk("IDAT", zeros(1)));
      files["10 by 10 with 1.5 GB of pixels"] = png(10, 10, chunk("IDAT", zeros(1_500)));
      files["10 by 10 with 1.5 GB of text"] = png(10, 10,
        chunk("zTXt", Buffer.concat([Buffer.from("Comment\\0\\0"), zeros(1_500)])), chunk("IDAT", deflateSync(Buffer.alloc(110))));
      ${FINE}`);
    for (const [name, picture] of Object.entries(files))
      expect({ name, small: picture.length < 4_000_000 }).toEqual({ name, small: true });
    const { fine, ...bombs } = said(convert(files));
    expect(fine).toBe(200);
    expect(bombs["12,000 by 12,000"]).toBe("too_large");
    // A crash, a timeout or a kill for memory answers `failed` or `busy`.
    expect(Object.entries(bombs).filter(([, code]) => code === "failed" || code === "busy")).toEqual([]);
    const events = inside(WORKER, `console.log(await Bun.file("/sys/fs/cgroup/memory.events").text())`);
    expect(events).toMatch(/^oom_kill 0$/m);
  }, 120_000);

  test("more than 30 MB, or a body of unnamed length, is refused", () => {
    const answer = inside(
      CALLER,
      `${CALL}
      const large = await call(new Uint8Array(input.bytes));
      const unnamed = await call(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(10)); c.close(); } }), { duplex: "half" });
      console.log(large.status, unnamed.status);`,
      JSON.stringify({ bytes: 30_000_001 }),
    );
    expect(answer).toBe("413 411");
  }, 60_000);
});

test("no metadata is left in any output, a position least of all", () => {
  const files = pictures(`
    const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="SecretXmp"/></rdf:RDF></x:xmpmeta>';
    const photo = () => flat(64, 48).withIccProfile("p3").withXmp(xmp).withExif({
      IFD0: { Make: "SecretCam" },
      IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1", GPSMapDatum: "SecretPlace" },
    });
    for (const format of ["jpeg", "png", "webp", "avif"]) files[format] = await photo().toFormat(format).toBuffer();
    files["webp with alpha"] = await photo().ensureAlpha(0.5).webp().toBuffer();
    const comment = Buffer.from("SecretComment");
    files["jpeg with a comment"] = Buffer.concat([files.jpeg.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, comment.length + 2]), comment, files.jpeg.subarray(2)]);
    files["png with text"] = Buffer.concat([files.png.subarray(0, 33), chunk("tEXt", Buffer.from("Comment\\0SecretComment")), files.png.subarray(33)]);
    files["jpeg with a tail"] = Buffer.concat([files.jpeg, Buffer.from("SecretTail")]);
    for (const [name, file] of Object.entries(files)) {
      const { exif, xmp, icc } = await sharp(file).metadata();
      const held = exif?.includes("SecretCam") && exif.includes("SecretPlace") && xmp?.includes("SecretXmp") && icc;
      if (!held) throw new Error(name + " holds no metadata to lose");
    }`);
  const answers = convert(files);
  expect(answers).toHaveLength(8);
  for (const { name, status, body } of answers) {
    const webp = Buffer.from(body, "base64");
    // WebP keeps each kind of metadata in a chunk of its own (EXIF, "XMP ", ICCP), so only picture chunks may be there.
    const chunks: string[] = [];
    for (let at = 12; at + 8 <= webp.length; at += 8 + webp.readUInt32LE(at + 4) + (webp.readUInt32LE(at + 4) % 2))
      chunks.push(webp.toString("latin1", at, at + 4));
    const other = chunks.filter((type) => !["VP8 ", "VP8L", "VP8X", "ALPH"].includes(type));
    const secret = webp.includes("Secret");
    expect({ name, status, picture: chunks.length > 0, other, secret }).toEqual({
      ...{ name, status: 200, picture: true },
      ...{ other: [], secret: false },
    });
  }
}, 120_000);

test("a cancelled conversion's process ends and the next picture is converted", async () => {
  // 25 megapixels of noise in AVIF, which keep a job busy for seconds on half a core.
  const { slow } = pictures(`
    const noise = { type: "gaussian", mean: 128, sigma: 40 };
    const tile = await sharp({ create: { width: 256, height: 256, channels: 3, noise } }).png().toBuffer();
    files.slow = await flat(5_000, 5_000).composite([{ input: tile, tile: true }]).avif({ effort: 0 }).toBuffer();`);
  const leaving = `${CALL}
    const { existsSync } = await import("node:fs");
    const leave = new AbortController();
    const answer = call(Buffer.from(input.slow, "base64"), { signal: leave.signal }).then((r) => "answered " + r.status, () => "left");
    while (!existsSync("/tmp/leave")) await Bun.sleep(20);
    leave.abort();
    console.log(await answer);`;
  const request = Bun.spawn(["docker", "exec", "-i", CALLER, "bun", "-e", leaving], {
    stdin: Buffer.from(JSON.stringify({ slow })),
    stdout: "pipe",
    stderr: "inherit",
  });
  await until("a job runs", () => jobs().length === 1, 15_000);
  inside(CALLER, `await Bun.write("/tmp/leave", "")`);
  expect((await new Response(request.stdout).text()).trim()).toBe("left");
  await until("its process is gone", () => jobs().length === 0, 1_500);
  expect(run(["docker", "logs", WORKER])).toContain('"status":499');
  expect(said(convert(pictures(FINE)))).toEqual({ fine: 200 });
}, 120_000);

describe("what it can reach", () => {
  test("it runs unprivileged and can write only to /tmp", () => {
    const answer = inside(
      WORKER,
      `const { writeFileSync } = await import("node:fs");
      const status = await Bun.file("/proc/1/status").text();
      const field = (name) => new RegExp("^" + name + ":\\\\s*(\\\\S+)", "m").exec(status)[1];
      const write = (path) => { try { writeFileSync(path, ""); return "written"; } catch (cause) { return cause.code; } };
      console.log(JSON.stringify({
        user: field("Uid"), capabilities: field("CapEff") + field("CapBnd"), noNewPrivileges: field("NoNewPrivs"),
        writes: ["/app/apps/image-worker/src/x", "/usr/lib/x", "/etc/x", "/x", "/tmp/x"].map(write),
      }));`,
    );
    expect(JSON.parse(answer)).toEqual({
      user: "65532",
      capabilities: "0".repeat(32),
      noNewPrivileges: "1",
      writes: ["EROFS", "EROFS", "EROFS", "EROFS", "written"],
    });
  });

  test("the image holds no secret, and the worker is given its certificate, its key and its caller's CA alone", () => {
    const walk = `const { readdirSync, readFileSync, lstatSync } = await import("node:fs");
      const KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----\\s+[A-Za-z0-9+/=]{20}/;
      const found = [];
      let read = 0;
      const walk = (folder) => {
        for (const name of readdirSync(folder || "/")) {
          const path = folder + "/" + name;
          if (["/proc", "/sys", "/dev"].includes(path)) continue;
          const entry = lstatSync(path);
          if (entry.isDirectory()) walk(path);
          if (!entry.isFile()) continue;
          read++;
          if (/^\\.(env|npmrc)|\\.(key|p12|pfx)$/.test(name)) found.push(path);
          else if (entry.size < 5_000_000 && KEY.test(readFileSync(path, "latin1"))) found.push(path);
        }
      };
      walk("");
      console.log(JSON.stringify({ found, many: read > 200 }));`;
    // As root, so that no folder is closed to the search.
    const found = run(["docker", "run", "--rm", "--network", "none", "--user", "0", IMAGE, "-e", walk]);
    expect(JSON.parse(found)).toEqual({ found: [], many: true });
    const settings = JSON.parse(run(["docker", "inspect", "--format", "{{json .Config.Env}}", IMAGE])) as string[];
    expect(settings.filter((each) => /secret|token|password|key/i.test(each))).toEqual([]);
    const given = `const { readdirSync } = await import("node:fs"); console.log(readdirSync("/run/secrets").sort().join(" "));`;
    expect(inside(WORKER, given)).toBe("api_server_ca image_worker_tls_cert image_worker_tls_key");
  }, 60_000);
});
