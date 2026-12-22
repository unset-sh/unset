import { afterEach, describe, expect, test } from "bun:test";
import type { ImageUploads } from "../../domains/image/upload.ts";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import { createLogger } from "../../shared/log/index.ts";
import { apiListen, createServer } from "./serve.ts";
import { testDeps } from "./test-deps/index.ts";
import { problemOf } from "./test-deps/requests.ts";

const quiet = createLogger({ service: "backend", commit: "a".repeat(40), env: "test", write: () => {} });
const DRAFT = { ok: true, draft: { id: "11111111-1111-4111-8111-111111111111", width: 4, height: 3 } } as const;
type UploadResult = Awaited<ReturnType<ImageUploads["upload"]>>;
/** Long enough that a test which waits it out has failed. */
const LONG_MS = 60_000;

/** A picture's body, and how often the server asked for a part of it. */
function picture() {
  const seen = { asked: 0 };
  const stream = new ReadableStream(
    {
      pull(controller) {
        seen.asked += 1;
        controller.enqueue(new Uint8Array(16));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { seen, stream };
}

/** The API with a member per `x-member` header, whose picture work ends when the test says so. */
function server(waitMs: number, upload?: () => Promise<UploadResult>, bodyMs?: number) {
  const working: ((result: UploadResult) => void)[] = [];
  const started = { count: 0, more: () => {} };
  const app = createServer(
    testDeps({
      sessions: {
        current: async (headers) => {
          const member = headers.get("x-member");
          return member === null
            ? null
            : { did: parseDid(`did:plc:${member.repeat(24)}`) as Did, expiresAt: new Date() };
        },
      },
      authorizer: { may: async () => "allow" as const },
      images: {
        open: true,
        upload:
          upload ??
          (() =>
            new Promise((done) => {
              working.push(done);
              started.count += 1;
              started.more();
            })),
      },
    }),
    quiet,
    { waitMs, ...(bodyMs === undefined ? {} : { bodyMs }) },
  );
  const send = (member: string | undefined, body: ReadableStream | Uint8Array = new Uint8Array(16)) =>
    Promise.resolve(
      app.handle(
        new Request("http://backend/me/images", {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            ...(member === undefined ? {} : { "x-member": member }),
          },
          body,
        }),
      ),
    );
  const running = async (count: number) => {
    while (started.count < count) await new Promise<void>((more) => (started.more = more));
  };
  return { app, send, running, working };
}

describe("uploads at once", () => {
  const open: { stop: () => unknown }[] = [];
  afterEach(async () => {
    for (const each of open.splice(0)) await each.stop();
  });

  test("a third picture stays unread until one of the two before it is done, then lands", async () => {
    const { send, running, working } = server(LONG_MS);
    const before = [send("a"), send("b")];
    await running(2);
    const { seen, stream } = picture();
    const third = send("c", stream);
    await Bun.sleep(20);
    expect(seen.asked).toBe(0);
    working[0]?.(DRAFT);
    await running(3);
    expect(seen.asked).toBe(1);
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all([...before, third])).map(({ status }) => status)).toEqual([201, 201, 201]);
  });

  test("one that gets no place in time is told busy, its picture never read, while pages are still answered", async () => {
    const { app, send, running, working } = server(30);
    const before = [send("a"), send("b")];
    await running(2);
    const { seen, stream } = picture();
    const third = await send("c", stream);
    expect(third.status).toBe(503);
    expect(await problemOf(third)).toMatchObject({ status: 503, code: "busy" });
    expect(seen.asked).toBe(0);
    expect((await app.handle(new Request("http://backend/me/trust"))).status).toBe(401);
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all(before)).map(({ status }) => status)).toEqual([201, 201]);
  });

  test("an upload that is refused, or fails, gives its place back", async () => {
    let works = false;
    const { send } = server(30, async () => {
      if (works) return DRAFT;
      throw new Error("the store is gone");
    });
    const statuses: number[] = [];
    for (let round = 0; round < 3; round += 1) statuses.push((await send(undefined)).status, (await send("a")).status);
    expect(statuses).toEqual([401, 500, 401, 500, 401, 500]);
    works = true;
    expect((await send("a")).status).toBe(201);
  });

  test("two callers who send a byte a second are cut off, and the pictures waiting behind them land", async () => {
    const { app } = server(LONG_MS, async () => DRAFT, 1_500);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const { port } = app.server as { port: number };
    const slow = async () => {
      let heard = (_answer: string) => {};
      const answer = new Promise<string>((answered) => (heard = answered));
      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port,
        socket: { data: (_socket, data) => heard(data.toString()) },
      });
      socket.write("POST /me/images HTTP/1.1\r\nhost: backend\r\nx-member: a\r\ncontent-length: 1000000\r\n\r\nhalf");
      const drip = setInterval(() => socket.write("x"), 1_000);
      open.push({ stop: () => (clearInterval(drip), socket.terminate()) });
      return { answer };
    };
    const cut = await Promise.all([slow(), slow()]);
    await Bun.sleep(50);
    const landed = await Promise.all(
      ["b", "c"].map((member) =>
        fetch(`http://127.0.0.1:${port}/me/images`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", "x-member": member },
          body: new Uint8Array(16),
          signal: AbortSignal.timeout(4_000),
        }).then(({ status }) => status),
      ),
    );
    expect(landed).toEqual([201, 201]);
    for (const { answer } of cut) expect(await answer).toStartWith("HTTP/1.1 400 ");
  });

  test("a caller who leaves half-way through sending, or while waiting, gives the place back", async () => {
    const { app } = server(LONG_MS, async () => DRAFT);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const { port } = app.server as { port: number };
    const connect = async () => {
      const socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } });
      socket.write("POST /me/images HTTP/1.1\r\nhost: backend\r\nx-member: a\r\ncontent-length: 1000000\r\n\r\nhalf");
      return socket;
    };
    // Two hold the places and two wait for one; none of them ever sends the rest.
    const sockets = await Promise.all([connect(), connect(), connect(), connect()]);
    await Bun.sleep(50);
    for (const socket of sockets) socket.terminate();
    const response = await fetch(`http://127.0.0.1:${port}/me/images`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-member": "b" },
      body: new Uint8Array(16),
      signal: AbortSignal.timeout(3_000),
    });
    expect(response.status).toBe(201);
  });
});
