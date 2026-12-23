import { afterEach, describe, expect, test } from "bun:test";
import type { ImageUploads } from "../modules/image/upload.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { createLogger } from "../shared/log/index.ts";
import { apiListen, createServer } from "../serve.ts";
import { PICTURES_HELD } from "../shared/http/upload-places.ts";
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

/** A body that has begun and arrives no further until `end` breaks it off. */
function endless() {
  let end = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16));
      end = () => controller.error(new Error("the sender left"));
    },
  });
  return { stream, end: () => end() };
}

const PIXELS = { width: 4, height: 3 };

/** The API with a member per `x-member` header, whose picture work ends when the test says so. */
function server(
  waitMs: number,
  upload?: (did: Did, picture: Uint8Array) => Promise<UploadResult>,
  bodyMs?: number,
  trust: Partial<ReturnType<typeof testDeps>["trust"]> = {},
) {
  const working: ((result: UploadResult) => void)[] = [];
  const started = { count: 0, more: () => {} };
  const work: NonNullable<typeof upload> =
    upload ??
    (() =>
      new Promise<UploadResult>((done) => {
        working.push(done);
        started.count += 1;
        started.more();
      }));
  const app = createServer(
    testDeps({
      trust: { ...testDeps().trust, ...trust },
      libraryImages: { read: async () => ({ ok: true, bytes: new Uint8Array(16), pixels: PIXELS }) },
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
        upload: work,
        reuse: (did) => work(did, new Uint8Array(0)),
      },
    }),
    quiet,
    { waitMs, ...(bodyMs === undefined ? {} : { bodyMs }) },
  );
  const send = (
    member: string | undefined,
    body: ReadableStream | Uint8Array = new Uint8Array(16),
    signal?: AbortSignal,
  ) =>
    Promise.resolve(
      app.handle(
        new Request("http://backend/me/images", {
          method: "POST",
          headers: {
            "content-type": "application/octet-stream",
            ...(member === undefined ? {} : { "x-member": member }),
          },
          body,
          ...(signal === undefined ? {} : { signal }),
        }),
      ),
    );
  const fromLibrary = (member: string) =>
    Promise.resolve(
      app.handle(
        new Request("http://backend/me/images/from-library", {
          method: "POST",
          headers: { "content-type": "application/json", "x-member": member },
          body: JSON.stringify({
            rkey: "3kabcdefghi2a",
            cid: "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          }),
        }),
      ),
    );
  const running = async (count: number) => {
    while (started.count < count) await new Promise<void>((more) => (started.more = more));
  };
  return { app, send, fromLibrary, running, working };
}

describe("uploads at once", () => {
  const open: { stop: () => unknown }[] = [];
  afterEach(async () => {
    for (const each of open.splice(0)) await each.stop();
  });

  test("a third picture waits to be converted until one of the two before it is done, then lands", async () => {
    const { send, running, working } = server(LONG_MS);
    const before = [send("a"), send("b")];
    await running(2);
    const third = send("c");
    await Bun.sleep(20);
    expect(working).toHaveLength(2);
    working[0]?.(DRAFT);
    await running(3);
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all([...before, third])).map(({ status }) => status)).toEqual([201, 201, 201]);
  });

  test("a picture is not read while as many as fit in memory are held, and is told busy in time", async () => {
    const { app, send, running, working } = server(60);
    const before = [send("a"), send("b")];
    await running(2);
    // Arriving, so they hold memory and wait for nothing.
    const arriving = ["c", "d", "e", "f"].slice(0, PICTURES_HELD - 2).map((member) => {
      const { stream, end } = endless();
      return { end, answer: send(member, stream) };
    });
    await Bun.sleep(10);
    const { seen, stream } = picture();
    const last = await send("g", stream);
    expect(last.status).toBe(503);
    expect(await problemOf(last)).toMatchObject({ status: 503, code: "busy" });
    expect(seen.asked).toBe(0);
    expect((await app.handle(new Request("http://backend/me/trust"))).status).toBe(401);
    for (const { end } of arriving) end();
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all(before)).map(({ status }) => status)).toEqual([201, 201]);
    // Each place came back, so a new picture lands.
    await Promise.all(arriving.map(({ answer }) => answer));
    const next = send("g");
    await running(3);
    working[2]?.(DRAFT);
    expect((await next).status).toBe(201);
  });

  test("a member's second upload is told busy while their first is still going, and nobody else's is", async () => {
    const { send, running, working } = server(LONG_MS);
    const first = send("a");
    await running(1);
    expect((await send("a")).status).toBe(503);
    const other = send("b");
    await running(2);
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all([first, other])).map(({ status }) => status)).toEqual([201, 201]);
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

  test("a picture's memory is given back once it is answered, whether it became a draft, was refused or failed", async () => {
    const pictures: Uint8Array[] = [];
    const sizes: number[] = [];
    const answers = [
      async () => DRAFT,
      async () => ({ ok: false, code: "refused" }) as const,
      () => Promise.reject(new Error("the store is gone")),
    ];
    const { send } = server(LONG_MS, async (_did, picture) => {
      pictures.push(picture);
      sizes.push(picture.byteLength);
      return (answers[pictures.length - 1] as (typeof answers)[number])();
    });
    const statuses: number[] = [];
    for (let at = 0; at < answers.length; at += 1) statuses.push((await send("a")).status);
    expect(statuses).toEqual([201, 422, 500]);
    expect(sizes).toEqual([16, 16, 16]);
    expect(pictures.map(({ byteLength }) => byteLength)).toEqual([0, 0, 0]);
  });

  test("as many slow senders as fit in memory are cut off, and the pictures waiting behind them land", async () => {
    const { app } = server(LONG_MS, async () => DRAFT, 1_500);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const { port } = app.server as { port: number };
    const slow = async (member: string) => {
      let heard = (_answer: string) => {};
      const answer = new Promise<string>((answered) => (heard = answered));
      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port,
        socket: { data: (_socket, data) => heard(data.toString()) },
      });
      socket.write(
        `POST /me/images HTTP/1.1\r\nhost: backend\r\nx-member: ${member}\r\ncontent-length: 1000000\r\n\r\nhalf`,
      );
      const drip = setInterval(() => socket.write("x"), 1_000);
      open.unshift({ stop: () => (clearInterval(drip), socket.terminate()) });
      return { answer };
    };
    const cut = await Promise.all(["a", "b", "c", "d", "e", "f"].map(slow));
    await Bun.sleep(50);
    const landed = await Promise.all(
      ["g", "h"].map((member) =>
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

  test("two slow uploads by one member leave the places free: another member's picture lands meanwhile", async () => {
    const { app } = server(200, async () => DRAFT);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const { port } = app.server as { port: number };
    const slow = async (member: string) => {
      const heard = Promise.withResolvers<string>();
      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port,
        socket: { data: (_socket, data) => heard.resolve(data.toString()) },
      });
      open.unshift({ stop: () => socket.terminate() });
      socket.write(
        `POST /me/images HTTP/1.1\r\nhost: backend\r\nx-member: ${member}\r\ncontent-length: 1000000\r\n\r\nhalf`,
      );
      return heard.promise;
    };
    void slow("a");
    await Bun.sleep(50);
    // The same member's second is told so at once; two more members who are slow hold no place either.
    expect(await slow("a")).toStartWith("HTTP/1.1 503 ");
    void slow("b");
    void slow("c");
    await Bun.sleep(50);
    const landed = await fetch(`http://127.0.0.1:${port}/me/images`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-member": "d" },
      body: new Uint8Array(16),
      signal: AbortSignal.timeout(3_000),
    });
    expect(landed.status).toBe(201);
  });

  test("a member who leaves while their picture waits is not converted", async () => {
    const { app, send, running, working } = server(LONG_MS);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const { port } = app.server as { port: number };
    const before = [send("a"), send("b")];
    await running(2);
    const socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } });
    socket.write("POST /me/images HTTP/1.1\r\nhost: backend\r\nx-member: c\r\ncontent-length: 4\r\n\r\nfull");
    await Bun.sleep(50);
    socket.terminate();
    await Bun.sleep(50);
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all(before)).map(({ status }) => status)).toEqual([201, 201]);
    await Bun.sleep(50);
    expect(working).toHaveLength(2);
  });

  test("a caller who leaves half-way through sending, or while waiting, gives the place back", async () => {
    const { app } = server(LONG_MS, async () => DRAFT);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const { port } = app.server as { port: number };
    const connect = async (member: string) => {
      const socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } });
      socket.write(
        `POST /me/images HTTP/1.1\r\nhost: backend\r\nx-member: ${member}\r\ncontent-length: 1000000\r\n\r\nhalf`,
      );
      return socket;
    };
    // Six hold a place and two wait for one; none of them ever sends the rest.
    const sockets = await Promise.all(["a", "b", "c", "d", "e", "f", "g", "h"].map(connect));
    await Bun.sleep(50);
    for (const socket of sockets) socket.terminate();
    const response = await fetch(`http://127.0.0.1:${port}/me/images`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-member": "i" },
      body: new Uint8Array(16),
      signal: AbortSignal.timeout(3_000),
    });
    expect(response.status).toBe(201);
  });

  test("a picture from the library takes the member's one place and a place to be converted, as an upload does", async () => {
    const { send, fromLibrary, running, working } = server(LONG_MS);
    const before = [fromLibrary("a"), fromLibrary("b")];
    await running(2);
    for (const again of [fromLibrary("a"), send("a")]) {
      const answer = await again;
      expect([answer.status, ((await problemOf(answer)) as { code: string }).code]).toEqual([503, "busy"]);
    }
    const waiting = [send("c"), fromLibrary("d")];
    await Bun.sleep(20);
    expect(working).toHaveLength(2);
    working[0]?.(DRAFT);
    await running(3);
    working[1]?.(DRAFT);
    await running(4);
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all([...before, ...waiting])).map(({ status }) => status)).toEqual([201, 201, 201, 201]);
  });

  /** Sends `member`'s picture over a real connection and hangs up after 50 ms. */
  async function leaves(port: number, member: string) {
    const socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } });
    socket.write(`POST /me/images HTTP/1.1\r\nhost: backend\r\nx-member: ${member}\r\ncontent-length: 4\r\n\r\nfull`);
    await Bun.sleep(50);
    socket.terminate();
    await Bun.sleep(50);
  }

  test("a member who leaves while waiting to be converted is out of the line at once and can send again", async () => {
    const { app, send, running, working } = server(LONG_MS);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const before = [send("a"), send("b")];
    await running(2);
    await leaves((app.server as { port: number }).port, "c");
    const again = send("c");
    await Bun.sleep(20);
    working[0]?.(DRAFT);
    await running(3);
    for (const finish of working) finish(DRAFT);
    expect((await Promise.all([...before, again])).map(({ status }) => status)).toEqual([201, 201, 201]);
  });

  test("a member who leaves while waiting for memory is out of the line at once and can send again", async () => {
    const { app, send } = server(LONG_MS, async () => DRAFT);
    app.listen({ ...apiListen(0) });
    open.push(app);
    const arriving = ["a", "b", "c", "d", "e", "f"].slice(0, PICTURES_HELD).map((member) => {
      const { stream, end } = endless();
      return { end, answer: send(member, stream) };
    });
    await Bun.sleep(10);
    await leaves((app.server as { port: number }).port, "g");
    const again = send("g");
    await Bun.sleep(20);
    // One place comes back: to the member who is still here.
    arriving[0]?.end();
    expect((await again).status).toBe(201);
    for (const { end } of arriving.slice(1)) end();
    await Promise.all(arriving.map(({ answer }) => answer));
  });

  test("a request that is cancelled while its picture arrives stops being read and frees the member", async () => {
    const { send } = server(LONG_MS, async () => DRAFT);
    const leaving = new AbortController();
    const first = send("a", endless().stream, leaving.signal);
    await Bun.sleep(10);
    expect((await send("a")).status).toBe(503);
    leaving.abort();
    await first;
    expect((await send("a")).status).toBe(201);
  });

  test("a member with nothing left of today's uploads is told so before any of the picture is read", async () => {
    for (const [answer, status] of [
      ["limited", 429],
      ["unavailable", 503],
    ] as const) {
      const { send } = server(LONG_MS, async () => DRAFT, undefined, { allow: async () => answer });
      const { seen, stream } = picture();
      expect([(await send("a", stream)).status, seen.asked]).toEqual([status, 0]);
    }
  });

  test("a picture that never became one gives back what it was charged, once", async () => {
    const refunded: string[] = [];
    const { send } = server(LONG_MS, async () => DRAFT, 100, {
      allow: async () => "charged",
      refund: async (did, action) => void refunded.push(`${did.at(-1)} ${action}`),
    });
    expect((await send("a", new Uint8Array(0))).status).toBe(422);
    expect((await send("b", endless().stream)).status).toBe(400);
    expect(refunded).toEqual(["a upload", "b upload"]);
    expect((await send("c")).status).toBe(201);
    expect(refunded).toHaveLength(2);
  });
});
