// What the API's listener does with bodies that are too large, of unknown length, slow, or from nobody, seen from a raw
// socket: what a caller may send, and how long it may take, is decided before a route's own work starts.
import { afterEach, expect, test } from "bun:test";
import { createLogger } from "../shared/log/index.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { MAX_REQUEST_BODY_BYTES } from "@unset-sh/server-kit";
import { apiListen, createServer } from "../serve.ts";
import { testDeps } from "./test-deps/index.ts";

const quiet = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => undefined });
const open: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

/** The API on a real port: `x-member: a` is a signed-in member. `took` lists the bytes each picture arrived with. */
function api(bodyMs: number) {
  const took: number[] = [];
  const app = createServer(
    testDeps({
      sessions: {
        current: (headers) => {
          const member = headers.get("x-member");
          const did = member === null ? null : (parseDid(`did:plc:${member.repeat(24)}`) as Did);
          return Promise.resolve(did === null ? null : { did, expiresAt: new Date() });
        },
      },
      authorizer: { may: () => Promise.resolve("allow") },
      images: {
        open: true,
        upload: (_did, bytes) => {
          took.push(bytes.length);
          return Promise.resolve({ ok: false, code: "unreadable" });
        },
      },
    }),
    quiet,
    { waitMs: 50, bodyMs },
  );
  app.listen(apiListen(0));
  open.push(() => app.stop(true));
  return { port: app.server?.port ?? 0, took };
}

/** Sends `head`, then what `more` yields every 50 ms, and gives the answer's status line and how long it took. */
async function sent(port: number, head: readonly string[], more: () => string | undefined) {
  const answered = Promise.withResolvers<string>();
  const begun = performance.now();
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data: (_socket, data) => answered.resolve(data.toString()),
      close: () => answered.resolve("closed"),
    },
  });
  socket.write(`${["POST " + (head[0] ?? ""), "host: backend", ...head.slice(1)].join("\r\n")}\r\n\r\n`);
  const drip = setInterval(() => {
    const part = more();
    if (part !== undefined) socket.write(part);
  }, 50);
  open.push(() => (clearInterval(drip), socket.terminate()));
  const answer = await Promise.race([answered.promise, Bun.sleep(3_000).then(() => "no answer in 3 s")]);
  return { line: answer.split("\r\n")[0], body: answer.split("\r\n\r\n")[1] ?? "", ms: performance.now() - begun };
}

const chunk = (text: string) => `${text.length.toString(16)}\r\n${text}\r\n`;
const JSON_ROUTE = ["/auth/sign-in/atproto HTTP/1.1", "content-type: application/json"];
const PICTURE_ROUTE = ["/me/images HTTP/1.1", "content-type: application/octet-stream"];

test("a body with no declared length is cut at the route's limit while it still arrives", async () => {
  const { port } = api(10_000);
  const part = chunk("x".repeat(8_192));
  const answer = await sent(port, [...JSON_ROUTE, "transfer-encoding: chunked"], () => part);
  expect(answer.line).toBe("HTTP/1.1 413 Payload Too Large");
  expect(answer.body).toContain('"code":"payload_too_large"');
  expect(MAX_REQUEST_BODY_BYTES).toBe(4 * 8_192);
});

for (const [name, framing, part] of [
  ["declared", "content-length: 1000", "x"],
  ["undeclared", "transfer-encoding: chunked", chunk("x")],
] as const) {
  test(`a slow body of ${name} length is refused once its time is up`, async () => {
    const { port } = api(400);
    const answer = await sent(port, [...JSON_ROUTE, framing], () => part);
    expect(answer.line).toBe("HTTP/1.1 400 Bad Request");
    expect(answer.ms).toBeLessThan(1_500);
  });
}

test("a picture from nobody is refused before its body is waited for", async () => {
  const { port, took } = api(2_500);
  const answer = await sent(port, [...PICTURE_ROUTE, "content-length: 1000000"], () => undefined);
  expect(answer.line).toBe("HTTP/1.1 401 Unauthorized");
  expect(answer.ms).toBeLessThan(1_000);
  expect(took).toEqual([]);
});

test("a picture of no declared length arrives whole, and an empty one is refused", async () => {
  const { port, took } = api(2_000);
  const picture = (body: ReadableStream<Uint8Array> | undefined) =>
    fetch(`http://127.0.0.1:${port}/me/images`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-member": "a" },
      ...(body === undefined ? {} : { body }),
    });
  const parts = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 3; i += 1) controller.enqueue(new Uint8Array(100_000));
      controller.close();
    },
  });
  expect(await (await picture(parts)).json()).toMatchObject({ status: 422, code: "unreadable" });
  expect(took).toEqual([300_000]);
  expect(await (await picture(undefined)).json()).toMatchObject({ status: 422, code: "invalid_request" });
  expect(took).toHaveLength(1);
});

test("an agent's call and both space callbacks reach their route up to 32 KiB, declared or not, and not a byte past it", async () => {
  const reached: string[] = [];
  const answers = (name: string) => () => (reached.push(name), Promise.resolve(new Response("reached")));
  const app = createServer(
    testDeps({ agents: { ...testDeps().agents, mcp: answers("mcp"), oauth: answers("oauth") } }),
    quiet,
    { bodyMs: 5_000 },
  );
  app.listen(apiListen(0));
  open.push(() => app.stop(true));
  const space = { space: "at:space/x", token: "t" };
  const paths = [
    ["/mcp", {}, 200],
    ["/api/auth/oauth2/token", {}, 200],
    ["/xrpc/com.atproto.space.confirmRegistration", { ...space, challenge: "c" }, 403],
    ["/xrpc/com.atproto.space.notifySpaceUpdate", { ...space, update: {} }, 403],
  ] as const;
  for (const [path, body, status] of paths) {
    for (const [size, expected] of [
      [32_767, status],
      [32_768, status],
      [32_769, 413],
    ] as const) {
      // JSON may end in white space, so the body stays valid at any size.
      const bytes = new TextEncoder().encode(JSON.stringify(body).padEnd(size));
      const chunked = new ReadableStream<Uint8Array>({
        start: (controller) => (controller.enqueue(bytes), controller.close()),
      });
      for (const [framing, sent] of [
        ["declared", bytes],
        ["chunked", chunked],
      ] as const) {
        const answer = await fetch(`http://127.0.0.1:${app.server?.port}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: sent,
        });
        await answer.arrayBuffer();
        expect([path, size, framing, answer.status]).toEqual([path, size, framing, expected]);
      }
    }
  }
  expect(reached).toHaveLength(8);
});
