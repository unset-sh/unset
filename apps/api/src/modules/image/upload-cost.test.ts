// What reading one upload costs this process. Each file is as large as an upload may be, or tiny and claiming a lot,
// and goes through the real upload in a process of its own, where nothing else moves the memory reading.
import { expect, test } from "bun:test";
import { join } from "node:path";

const LIMIT = 30_000_000;

/** Prepended to each case: byte helpers, and `repeated(head, unit, tail)`, `unit` over and over up to the limit. */
const HELPERS = `
  const text = (value) => [...Buffer.from(value, "latin1")];
  const be16 = (value) => [value >>> 8, value & 255];
  const be32 = (value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  const box = (type, body) => [...be32(body.length + 8), ...text(type), ...body];
  const FTYP = box("ftyp", [...text("avif"), 0, 0, 0, 0, ...text("avif")]);
  const infe = (id) => box("infe", [2, 0, 0, 0, ...be16(id), 0, 0, ...text("Exif"), 0]);
  const avif = (iinf, iloc) => Uint8Array.from([...FTYP, ...box("meta", [0, 0, 0, 0, ...iinf, ...iloc])]);
  function repeated(head, unit, tail = []) {
    const file = new Uint8Array(${LIMIT});
    file.set(head);
    const count = Math.floor((file.length - head.length - tail.length) / unit.length);
    const body = file.subarray(head.length, head.length + count * unit.length);
    body.set(unit);
    for (let done = unit.length; done < body.length; done *= 2) body.copyWithin(done, 0, body.length - done);
    file.set(tail, head.length + body.length);
    return file.subarray(0, head.length + body.length + tail.length);
  }
  /** The sizes of the boxes that hold the repeated part, written once the file is laid out. */
  function sized(file, ...boxes) {
    for (const at of boxes) file.set(be32(file.length - at), at);
    return file;
  }
  const PNG = [...text("\\x89PNG\\r\\n\\x1a\\n"), ...be32(0), ...text("IHDR"), 0, 0, 0, 0];
`;

const CASES: [string, string, "unreadable" | "read"][] = [
  [
    "an AVIF of 1.7 KB whose items claim 65,535 extents that take no bytes",
    `avif(
      box("iinf", [0, 0, 0, 0, ...be16(200), ...Array.from({ length: 200 }, (_, id) => infe(id)).flat()]),
      box("iloc", [1, 0, 0, 0, 0, 0, ...be16(200), ...Array.from({ length: 200 }, (_, id) => [...be16(id), 0, 0, 0, 0, 255, 255]).flat()]),
    )`,
    "unreadable",
  ],
  [
    "an AVIF whose extents each reach to the end of the file",
    `(() => {
      const head = [...FTYP, ...box("meta", [0, 0, 0, 0,
        ...box("iinf", [0, 0, 0, 0, 0, 1, ...infe(1)]),
        ...box("iloc", [1, 0, 0, 0, 0x40, 0, 0, 1, 0, 1, 0, 0, 0, 0, 255, 255, ...Array(4 * 65535).fill(0)])])];
      return repeated(head, [0, 0, 0, 8, ...text("free")]);
    })()`,
    "unreadable",
  ],
  [
    "an AVIF of empty boxes",
    `repeated([...FTYP, ...box("meta", [0, 0, 0, 0,
      ...box("iinf", [0, 0, 0, 0, 0, 0]), ...box("iloc", [0, 0, 0, 0, 0, 0, 0, 0])])], [0, 0, 0, 8, ...text("junk")])`,
    "read",
  ],
  [
    "an AVIF of empty items",
    `sized(repeated([...FTYP, 0, 0, 0, 0, ...text("meta"), 0, 0, 0, 0, ...box("iloc", [0, 0, 0, 0, 0, 0, 0, 0]),
      0, 0, 0, 0, ...text("iinf"), 1, 0, 0, 0, 0, 0, 0, 0], infe(1)), 20, 48)`,
    "unreadable",
  ],
  [
    "an AVIF that places two million items",
    `sized(repeated([...FTYP, 0, 0, 0, 0, ...text("meta"), 0, 0, 0, 0, ...box("iinf", [0, 0, 0, 0, 0, 1, ...infe(1)]),
      0, 0, 0, 0, ...text("iloc"), 2, 0, 0, 0, 0, 0, 0, 0x1e, 0x84, 0x80], [0, 0, 0, 1, 0, 0, 0, 0, 0, 1]), 20, 67)`,
    "unreadable",
  ],
  ["a JPEG of nothing but markers", `repeated([0xff, 0xd8], [0xff, 0xd0])`, "unreadable"],
  [
    "a JPEG of tiny segments, every other one dropped",
    `repeated([0xff, 0xd8], [0xff, 0xdb, 0, 2, 0xff, 0xfe, 0, 2], [0xff, 0xda, 0, 2, 0, 0xff, 0xd9])`,
    "read",
  ],
  [
    "a PNG of empty chunks, every other one dropped",
    `repeated(PNG, [0, 0, 0, 0, ...text("IDAT"), 0, 0, 0, 0, 0, 0, 0, 0, ...text("tEXt"), 0, 0, 0, 0],
      [0, 0, 0, 0, ...text("IEND"), 0, 0, 0, 0])`,
    "read",
  ],
  [
    "a WebP of empty chunks, every other one dropped",
    `(() => {
      const file = repeated([...text("RIFF"), 0, 0, 0, 0, ...text("WEBP")], [...text("VP8L"), 0, 0, 0, 0, ...text("junk"), 0, 0, 0, 0]);
      new DataView(file.buffer).setUint32(4, file.length - 8, true);
      return file;
    })()`,
    "read",
  ],
];

/** Runs `file` through the upload in a new process: the answer, the memory it added at its peak, and the time. */
async function cost(file: string): Promise<{ code: string; megabytes: number; ms: number }> {
  const script = `
    const { createImageUploads } = await import(${JSON.stringify(join(import.meta.dirname, "upload.ts"))});
    ${HELPERS}
    // The converter is the image worker, another process: reaching it means the file was read.
    const uploads = createImageUploads({
      check: async () => "clear",
      convert: async () => ({ ok: false, code: "busy" }),
      screen: async () => "clear",
      drafts: { start: async () => ({ ok: true, draft: { giveBack: async () => {} } }), take: async () => undefined, hashes: async () => undefined },
    });
    const upload = (bytes) => uploads.upload("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", bytes, "library");
    const file = ${file};
    await upload(new Uint8Array(100));
    // Bun answers maxRSS in kilobytes on every platform.
    const peak = () => process.resourceUsage().maxRSS / 1e3;
    const before = peak();
    const started = performance.now();
    const { code } = await upload(file);
    console.log(JSON.stringify({ code, megabytes: peak() - before, ms: performance.now() - started }));
  `;
  const run = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
  return JSON.parse(await new Response(run.stdout).text()) as Awaited<ReturnType<typeof cost>>;
}

test.each(CASES)("%s costs no more than its size allows", async (_name, file, answer) => {
  const { code, megabytes, ms } = await cost(file);
  expect(code).toBe(answer === "read" ? "busy" : answer);
  // Twice the largest file for its copy, and what is waiting to be collected.
  expect(megabytes).toBeLessThan(250);
  expect(ms).toBeLessThan(3_000);
});

test("a tiny file and one of nothing but markers cost next to nothing", async () => {
  const [[, tiny]] = CASES as [(typeof CASES)[number]];
  expect((await cost(tiny)).megabytes).toBeLessThan(10);
  expect((await cost("repeated([0xff, 0xd8], [0xff, 0xd0])")).megabytes).toBeLessThan(60);
});

test("a file of the largest size is copied once while its metadata is taken out", async () => {
  // Markers around one long run of picture data, as a photo is laid out.
  const { code, megabytes } = await cost(`repeated([0xff, 0xd8, 0xff, 0xda, 0, 2], [1], [0xff, 0xd9])`);
  expect(code).toBe("busy");
  expect(megabytes).toBeLessThan(45);
});
