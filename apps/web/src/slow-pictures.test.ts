// Members who send a picture slowly, or hold a place with one that never ends, on the built server (server.ts) over real
// connections: they keep nobody else from adding one, and a slow sender whom nobody waits for finishes.
import { connect } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { naming } from "#lib/shell/opened-for.ts";
import { MAX_IN_FLIGHT, MAX_UPLOAD_BODY } from "./routes/(app)/me/images/limits.ts";
import { HOST, json, ORIGIN, problem, startApi, startWeb } from "./test/built-web.ts";

const DRAFT = { id: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", width: 10, height: 10 };
const letters = "abcdefghijklmnop";
const didOf = (member: number) => `did:plc:${letters.charAt(member).repeat(24)}`;
const tokenOf = (member: number) => `${letters.charAt(member).repeat(32)}.${"s".repeat(43)}=`;

let api: Awaited<ReturnType<typeof startApi>>;
let web: Awaited<ReturnType<typeof startWeb>>;
/** The size of each picture the API got. */
const arrived: number[] = [];
beforeAll(async () => {
  api = await startApi(({ path, token, body }) => {
    const member = Array.from(letters, (_, at) => tokenOf(at)).indexOf(token ?? "");
    if (member === -1) return problem(401, "no_session");
    if (path === "/me/images") {
      arrived.push(body.length);
      return json(DRAFT, 201);
    }
    if (path !== "/me/session") return problem(404, "not_found");
    return json({
      did: didOf(member),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      email: "confirmed",
      legal: AGREED_VERSIONS,
    });
  });
  web = await startWeb({ BACKEND_URL: api.url });
});
afterAll(async () => {
  await web.stop();
  api.stop();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const HEAD = '--b\r\ncontent-disposition: form-data; name="picture"; filename="p"\r\ncontent-type: image/png\r\n\r\n';
const END = "\r\n--b--\r\n";

/** `member` sends a picture of `size` bytes, `perTick` bytes each 100 ms, in a body said to be `length` bytes. */
function send(member: number, size: number, perTick: number, length = HEAD.length + size + END.length) {
  const begun = performance.now();
  const socket = connect(web.port, "127.0.0.1");
  let text = "";
  socket.on("data", (part: Buffer) => (text += part.toString("latin1")));
  socket.on("error", () => undefined);
  socket.write(
    `POST ${naming("/me/images", didOf(member))} HTTP/1.1\r\nhost: ${HOST}\r\norigin: ${ORIGIN}\r\nx-forwarded-for: 198.51.100.${member + 1}\r\n` +
      `cookie: __Host-sid=${tokenOf(member)}\r\ncontent-type: multipart/form-data; boundary=b\r\n` +
      `content-length: ${length}\r\n\r\n${HEAD}`,
  );
  let left = size;
  const more = setInterval(() => {
    const now = Math.min(left, perTick);
    left -= now;
    socket.write(Buffer.alloc(now, 1));
    if (left > 0) return;
    clearInterval(more);
    socket.write(END);
  }, 100);
  const stop = () => {
    clearInterval(more);
    socket.destroy();
  };
  const answer = (async () => {
    while (!/\r\n\r\n[^]+/.test(text) && !socket.destroyed) await sleep(20);
    const [, status = ""] = /^HTTP\/1\.1 (\d+)/.exec(text) ?? [];
    return { status: Number(status), text, seconds: (performance.now() - begun) / 1_000 };
  })();
  return { answer, stop };
}
/** One who sends a few bytes a second of the largest picture. */
const trickle = (member: number) => send(member, MAX_UPLOAD_BODY - 1_000, 10, MAX_UPLOAD_BODY);

test("someone whose picture comes at once gets a place that others hold with ones that hardly come", async () => {
  const slow = Array.from({ length: MAX_IN_FLIGHT }, (_, member) => trickle(member));
  try {
    await sleep(500);
    const { status, seconds, text } = await send(10, 200_000, 200_000).answer;
    expect([status, text.includes("picture.crowded")]).toEqual([201, false]);
    expect(seconds).toBeLessThan(10);
    const gone = await Promise.race(slow.map(({ answer }) => answer));
    expect([gone.status, gone.text.includes("picture.too_slow")]).toEqual([503, true]);
  } finally {
    for (const each of slow) each.stop();
  }
}, 30_000);

test("a slow picture that nobody waits behind arrives whole", async () => {
  arrived.length = 0;
  // 20 kB a second for 12 seconds: well below the pace, well past the grace.
  const { status, seconds } = await send(11, 240_000, 2_000).answer;
  expect([status, arrived]).toEqual([201, [240_000]]);
  expect(seconds).toBeGreaterThan(10);
}, 30_000);

test("a member's second tab is told that the first one's picture is still coming", async () => {
  const first = trickle(12);
  try {
    await sleep(300);
    const { status, seconds, text } = await send(12, 1_000, 1_000).answer;
    expect([status, text.includes("picture.busy")]).toEqual([503, true]);
    expect(seconds).toBeLessThan(2);
  } finally {
    first.stop();
  }
}, 30_000);
