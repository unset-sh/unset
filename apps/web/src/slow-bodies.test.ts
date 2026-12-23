// Callers who send a form's body slowly, or never end it, on the built server (server.ts): they keep a connection no
// longer than the answer needs, and hold up nobody else.
import { connect } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { AGREED_VERSIONS } from "#lib/legal/documents.ts";
import { naming } from "#lib/shell/opened-for.ts";
import { HOST, json, ORIGIN, problem, startApi, startWeb } from "./test/built-web.ts";

const BEN = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const TOKEN = `${"b".repeat(32)}.${"s".repeat(43)}=`;
const DEADLINE_MS = 5_000;

let api: Awaited<ReturnType<typeof startApi>>;
let web: Awaited<ReturnType<typeof startWeb>>;
beforeAll(async () => {
  api = await startApi(({ path, token }) => {
    if (path !== "/me/session") return problem(404, "not_found");
    if (token !== TOKEN) return problem(401, "no_session");
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    return json({
      did: BEN,
      expiresAt,
      email: "confirmed",
      legal: AGREED_VERSIONS,
    });
  });
  web = await startWeb({
    BACKEND_URL: api.url,
    REQUEST_DEADLINE_MS: String(DEADLINE_MS),
  });
});
afterAll(async () => {
  await web.stop();
  api.stop();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let address = 0;
/** Posts `path` with a body of 8000 bytes, one each 200 ms. Answers after how many seconds the answer and the end came. */
async function dribble(path: string, headers: Record<string, string>) {
  const begun = performance.now();
  const seconds = () => (performance.now() - begun) / 1_000;
  const socket = connect(web.port, "127.0.0.1");
  const lines = Object.entries({
    host: HOST,
    origin: ORIGIN,
    "x-forwarded-for": `198.51.100.${(address++ % 250) + 1}`,
    "content-type": "application/x-www-form-urlencoded",
    "content-length": "8000",
    ...headers,
  }).map(([name, value]) => `${name}: ${value}\r\n`);
  socket.write(`POST ${path} HTTP/1.1\r\n${lines.join("")}\r\n`);
  const more = setInterval(() => socket.write("a"), 200);
  let answered = Number.POSITIVE_INFINITY;
  socket.once("data", () => (answered = seconds()));
  socket.on("error", () => undefined);
  const closed = new Promise<number>((done) => socket.once("close", () => done(seconds())));
  const ended = await Promise.race([closed, sleep(20_000).then(() => Number.POSITIVE_INFINITY)]);
  clearInterval(more);
  socket.destroy();
  return { answered, ended };
}

test.each([
  ["a member's form is read until the deadline", naming("/settings/search?/save", BEN), `__Host-sid=${TOKEN}`, 5, 5],
  ["a form refused before it is read is not waited for", "/settings/search?/save", "", 50, 0],
])("%s, and the connection ends soon after", { timeout: 40_000 }, async (_, path, cookie, count, answeredAfter) => {
  const slow = Array.from({ length: count }, () => dribble(path, { cookie }));
  await sleep(300);
  const begun = performance.now();
  expect((await web.call("/")).status).toBe(200);
  expect(performance.now() - begun).toBeLessThan(1_000);
  for (const each of await Promise.all(slow)) {
    expect(each.answered).toBeGreaterThanOrEqual(answeredAfter - 0.1);
    expect(each.answered).toBeLessThan(answeredAfter + 3);
    expect(each.ended).toBeLessThan(answeredAfter + 9);
  }
});

test("a connection whose headers do not arrive ends", { timeout: 40_000 }, async () => {
  const socket = connect(web.port, "127.0.0.1");
  socket.on("error", () => undefined);
  socket.write(`GET / HTTP/1.1\r\nhost: ${HOST}\r\nx-slow: `);
  const more = setInterval(() => socket.write("a"), 200);
  const begun = performance.now();
  await Promise.race([new Promise((done) => socket.once("close", done)), sleep(20_000)]);
  clearInterval(more);
  socket.destroy();
  expect(performance.now() - begun).toBeLessThan(15_000);
});

test(
  "a body that ends in time after its answer leaves the connection for the next request",
  { timeout: 20_000 },
  async () => {
    const socket = connect(web.port, "127.0.0.1");
    let heard = "";
    socket.on("data", (part) => (heard += part.toString("latin1")));
    const answers = () => heard.match(/HTTP\/1\.1 \d+/g) ?? [];
    const head = (method: string, path: string, length: number) =>
      `${method} ${path} HTTP/1.1\r\nhost: ${HOST}\r\norigin: ${ORIGIN}\r\nx-forwarded-for: 198.51.100.251\r\n` +
      `content-type: application/x-www-form-urlencoded\r\ncontent-length: ${length}\r\n\r\n`;
    try {
      socket.write(`${head("POST", "/settings/search?/save", 2)}a`);
      await expect.poll(() => answers().length, { timeout: 3_000 }).toBe(1);
      socket.write(`b${head("GET", "/health", 0)}`);
      await expect.poll(() => answers().at(-1), { timeout: 3_000 }).toBe("HTTP/1.1 200");
      await sleep(6_000);
      expect(answers()).toHaveLength(2);
    } finally {
      socket.destroy();
    }
  },
);
