// What the one guarded fetch promises about a connection, seen from real servers on loopback: when it tries again, what
// ends it, what it leaves behind, and which error each network failure becomes.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { IncomingMessage } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { type FetchDefaults, guardedFetch } from "./library-fetch.ts";
import { atproto, internalPolicy, linkPage } from "./policies.ts";
import {
  type FakeServer,
  fakeResolver,
  type Handler,
  httpServer,
  httpsServer,
  loopbackDial,
  testCertificate,
} from "./remote.fake.ts";
import { createNetGuardWith, type GuardedRequest } from "./request.ts";
import { NetGuardError } from "./resolve.ts";

const tls = testCertificate();
const [FIRST, SECOND, THIRD] = ["93.184.215.14", "93.184.215.15", "93.184.215.16"];
const HOST = "https://files.example/";
const SERVICE = "http://service/";
const service = internalPolicy("service", ["http://service"]);

let handler: Handler = (_req, res) => res.end("ok");
let https: FakeServer;
let http: FakeServer;
beforeAll(async () => {
  https = await httpsServer(tls, (req, res) => handler(req, res));
  http = await httpServer((req, res) => handler(req, res));
});
afterAll(async () => {
  await https.close();
  await http.close();
});

const rawServers: { server: Server; sockets: Set<Socket> }[] = [];
afterEach(async () => {
  for (const { server, sockets } of rawServers.splice(0)) {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
/** A TCP server that does `on` with each connection's first bytes, for answers no HTTP server would give. */
async function rawServer(on: (socket: Socket) => void) {
  const sockets = new Set<Socket>();
  const closed = Promise.withResolvers<void>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.once("close", () => closed.resolve());
    socket.once("data", () => on(socket));
  });
  rawServers.push({ server, sockets });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, sockets, closed: closed.promise };
}

function guardOn(port: number, addresses: readonly string[] = [FIRST], ca = tls.cert) {
  const dial = loopbackDial(port);
  const guard = createNetGuardWith(
    { internalHosts: ["unset.ac"], allowLoopback: false, commit: "c".repeat(40), ca },
    {
      lookup: fakeResolver({
        "files.example": addresses,
        "bsky.social": addresses,
        "other.example": addresses,
        service: addresses.map((address) => address.replace("93.184.215", "10.0.0")),
      }).lookup,
      ...dial.hooks,
    },
  );
  return { guard, dialled: dial.dialled };
}

const codeOf = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "answered",
    (error: unknown) => (error instanceof NetGuardError ? error.code : String(error)),
  );
const ask = (port: number, req: Partial<GuardedRequest> = {}, addresses?: readonly string[]) => {
  const { guard, dialled } = guardOn(port, addresses);
  return { outcome: codeOf(guard.request(service, { url: SERVICE, ...req })), dialled };
};

describe("a network failure", () => {
  const answering = (text: string) => async () => (await rawServer((socket) => socket.end(text))).port;
  const failures: readonly [what: string, port: () => Promise<number>, code: string, tries: number][] = [
    ["a refused connection", () => Promise.resolve(1), "egress.connect", 2],
    [
      "a connection reset before the answer",
      async () => (await rawServer((socket) => socket.resetAndDestroy())).port,
      "egress.connect",
      2,
    ],
    ["a server that hangs up without an answer", answering(""), "egress.connect", 2],
    ["an answer that is not HTTP", answering("SSH-2.0-server\r\n\r\n"), "egress.connect", 1],
    ["a body cut short", answering("HTTP/1.1 200 OK\r\ncontent-length: 9\r\n\r\nshort"), "egress.connect", 1],
    ["broken chunks", answering("HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\nzz\r\n"), "egress.connect", 1],
  ];
  test.each(failures)("%s is a NetGuardError, never the TypeError Bun throws", async (_what, port, code, tries) => {
    const read = ask(await port(), {}, [FIRST, SECOND, THIRD]);
    expect(await read.outcome).toBe(code);
    expect(read.dialled).toHaveLength(tries);
    const write = ask(await port(), { method: "POST", body: new Uint8Array(1) }, [FIRST, SECOND, THIRD]);
    expect(await write.outcome).toBe(code);
    expect(write.dialled).toHaveLength(1);
  });

  test("a certificate for another name and a server without TLS are TLS failures and are not tried again", async () => {
    const wrongName = guardOn(https.port, [FIRST, SECOND]);
    expect(await codeOf(wrongName.guard.request(atproto, { url: "https://other.example/" }))).toBe("egress.tls");
    const plain = guardOn((await rawServer((socket) => socket.end("no TLS here"))).port, [FIRST, SECOND]);
    expect(await codeOf(plain.guard.request(atproto, { url: HOST }))).toBe("egress.tls");
    expect([wrongName.dialled, plain.dialled]).toEqual([[FIRST], [FIRST]]);
  });
});

describe("what a server sends besides the body, without end,", () => {
  const CHUNKED = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n";
  const LETTERS = "a".repeat(64 * 1024);
  const HINT = "HTTP/1.1 103 Early Hints\r\nlink: </a>\r\n\r\n";
  test.each([
    ["in a header", "HTTP/1.1 200 OK\r\nx: ", LETTERS, "egress.connect"],
    ["in a chunk's extension", `${CHUNKED}1;`, LETTERS, "egress.connect"],
    ["after the last chunk", `${CHUNKED}1\r\na\r\n0\r\nx: `, LETTERS, "answered"],
    // Bun 1.5.0 takes any amount (src/http/lib.rs, `max_interim_len`), so only the time bounds these.
    ["as answers before the answer", HINT, HINT.repeat(1000), "egress.timeout"],
  ])("%s ends no later than the deadline, and with the connection", async (_where, first, more, outcome) => {
    const { port, closed } = await rawServer((socket) => {
      const send = () => {
        while (!socket.destroyed && socket.write(more));
        if (!socket.destroyed) socket.once("drain", send);
      };
      socket.write(first);
      send();
    });
    expect(await ask(port, { timeoutMs: 300, maxBytes: 1024 }).outcome).toBe(outcome);
    await closed;
  });
});

describe("a deadline or a caller that leaves", () => {
  /** Settles only when the guard ends it: a request that outlived its deadline would fail the test's own limit. */
  const both = [
    ["the deadline", () => ({ timeoutMs: 150 })],
    ["the caller", () => ({ signal: AbortSignal.timeout(150) })],
  ] as const;

  test.each(both)(
    "%s ends an upload whose source has gone quiet, and its source is told",
    async (_who, limit) => {
      let told = false;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new Uint8Array(8)),
        cancel: () => {
          told = true;
        },
      });
      const { outcome, dialled } = ask(http.port, { method: "POST", body, ...limit() });
      expect(await outcome).toBe("egress.timeout");
      expect(dialled).toEqual([]);
      expect(told).toBe(true);
    },
    2_000,
  );

  test.each(["identity", "gzip"])(
    "ends a stalled %s answer and closes its connection",
    async (encoding) => {
      for (const [, limit] of both) {
        const start = `HTTP/1.1 200 OK\r\ncontent-encoding: ${encoding}\r\ncontent-length: 999\r\n\r\n`;
        const stalled = await rawServer((socket) => socket.write(Buffer.concat([Buffer.from(start), gzipSync("x")])));
        expect(await ask(stalled.port, limit()).outcome).toBe("egress.timeout");
        await stalled.closed;
      }
    },
    4_000,
  );
});

describe("an answer that is refused", () => {
  // Within half a second: without being told, Bun closes the connection only once the answer is garbage-collected.
  test.each([
    ["a redirect", "302 Found\r\nlocation: /x", {}, "egress.redirect"],
    ["of another type", "200 OK\r\ncontent-type: text/html", { accept: ["application/json"] }, "egress.content_type"],
    ["in an unknown encoding", "200 OK\r\ncontent-encoding: zstd", {}, "egress.encoding"],
    ["too large", "200 OK", { maxBytes: 4 }, "egress.too_large"],
  ] as const)(
    "closes its connection at once though more was coming (%s)",
    async (_why, head, req, code) => {
      const server = await rawServer((socket) => {
        socket.write(`HTTP/1.1 ${head}\r\ntransfer-encoding: chunked\r\n\r\n5\r\nhello\r\n`);
      });
      expect(await ask(server.port, req).outcome).toBe(code);
      await server.closed;
    },
    500,
  );

  test("may have used several encodings at once, which are not unwrapped", async () => {
    for (const encoding of ["gzip, br", "gzip, gzip", "gzip,", "gzip;q=1"]) {
      handler = (_req, res) => {
        res.writeHead(200, { "content-encoding": encoding });
        res.end(brotliCompressSync(gzipSync("hello")));
      };
      expect(await ask(http.port).outcome, encoding).toBe("egress.encoding");
    }
  });

  test("may have ended in the middle of its encoding", async () => {
    const plain = "hello".repeat(99);
    const whole = { gzip: gzipSync(plain), deflate: deflateSync(plain), br: brotliCompressSync(plain) };
    for (const [encoding, encoded] of Object.entries(whole)) {
      handler = (_req, res) => {
        res.writeHead(200, { "content-encoding": encoding });
        res.end(encoded.subarray(0, -4));
      };
      expect(await ask(http.port).outcome, encoding).toBe("egress.encoding");
    }
  });
});

test("the byte limit holds for the bytes sent and for the bytes they decode to, each up to the last one", async () => {
  const noise = crypto.getRandomValues(new Uint8Array(4_096));
  const zeros = new Uint8Array(4_096);
  for (const plain of [noise, zeros]) {
    const sent = gzipSync(plain);
    handler = (_req, res) => {
      res.writeHead(200, { "content-encoding": "gzip", "transfer-encoding": "chunked" });
      res.end(sent);
    };
    const limit = Math.max(sent.length, plain.length); // random bytes grow when compressed, zeros shrink
    expect(await ask(http.port, { maxBytes: limit }).outcome).toBe("answered");
    expect(await ask(http.port, { maxBytes: limit - 1 }).outcome).toBe("egress.too_large");
  }
});

describe("a redirect", () => {
  const to = (location: string) => {
    const seen: { at: string; headers: IncomingMessage["headers"] }[] = [];
    handler = (req, res) => {
      seen.push({ at: `${req.headers.host}${req.url}`, headers: req.headers });
      if (req.url === "/") res.writeHead(302, { location });
      res.end("ok");
    };
    return seen;
  };

  test.each([
    "authorization",
    "cookie",
    "proxy-authorization",
    "dpop",
    "Authorization",
    "COOKIE",
    "Proxy-Authorization",
    "DPoP",
  ])("to another origin is refused when the request carries %s", async (name) => {
    const { guard } = guardOn(https.port);
    const req = { url: HOST, redirects: 1, headers: { [name]: "secret" } };
    const elsewhere = to("https://bsky.social/next");
    expect(await codeOf(guard.request(linkPage, req))).toBe("egress.redirect");
    expect(elsewhere.map(({ at }) => at)).toEqual(["files.example/"]);
    const same = to("/next");
    expect(await codeOf(guard.request(linkPage, req))).toBe("answered");
    expect(same.at(-1)).toMatchObject({ at: "files.example/next", headers: { [name.toLowerCase()]: "secret" } });
  });

  test("from https to http is refused, also to a host the guard may reach in plain http", async () => {
    const resolver = fakeResolver({ "files.example": [FIRST], localhost: ["127.0.0.1"] });
    const guard = createNetGuardWith(
      { internalHosts: [], allowLoopback: true, commit: "c".repeat(40), ca: tls.cert },
      { lookup: resolver.lookup, dial: () => "127.0.0.1", port: https.port },
    );
    to(`http://localhost:${http.port}/next`);
    expect(await codeOf(guard.request(linkPage, { url: HOST, redirects: 1 }))).toBe("egress.redirect");
    expect(resolver.calls).toEqual(["files.example"]);
  });
});

describe("what a whole call may use, over a redirect", () => {
  /** A guard for the two-address service, whose name takes `dnsMs` to look up. */
  const slowNames = (dnsMs: number) => {
    const dial = loopbackDial(http.port);
    const lookup = async () => {
      await Bun.sleep(dnsMs);
      return [{ address: "10.0.0.14" }, { address: "10.0.0.15" }];
    };
    const settings = { internalHosts: [], allowLoopback: false, commit: "c".repeat(40) };
    return { guard: createNetGuardWith(settings, { lookup, ...dial.hooks }), dialled: dial.dialled };
  };
  /** Answers the nth request, counted from 1; "lost" drops its connection. */
  const answering = (...answers: ("lost" | "redirect" | "ok")[]) => {
    handler = (_req, res) => {
      const answer = answers.shift();
      if (answer === "lost") return res.destroy();
      if (answer === "redirect") res.writeHead(302, { location: "/next" });
      return res.end("ok");
    };
  };

  test("one lost connection may be made good, at either target, and a second one ends the call", async () => {
    const [A, B] = ["10.0.0.14", "10.0.0.15"];
    for (const [answers, outcome, tried] of [
      [["lost", "redirect", "ok"], "answered", [A, B, A]],
      [["redirect", "lost", "ok"], "answered", [A, A, B]],
      [["lost", "redirect", "lost", "ok"], "egress.connect", [A, B, A]],
    ] as const) {
      answering(...answers);
      const { guard, dialled } = slowNames(0);
      expect(await codeOf(guard.request(service, { url: SERVICE, redirects: 1 }))).toBe(outcome);
      expect(dialled).toEqual([...tried]);
    }
  });

  test("the time DNS, a lost connection and a redirect took is not there for the body", async () => {
    const [limit, step, body] = [1_000, 150, 600];
    const run = (wait: number) => {
      const steps = ["lost", "redirect", "ok"];
      handler = (_req, res) => {
        const answer = steps.shift();
        if (answer === "ok") {
          res.write("the body has started");
          setTimeout(() => res.end(), body);
          return;
        }
        setTimeout(() => {
          if (answer === "lost") return res.destroy();
          res.writeHead(302, { location: "/next" });
          return res.end();
        }, wait);
      };
      return codeOf(slowNames(wait).guard.request(service, { url: SERVICE, redirects: 1, timeoutMs: limit }));
    };
    expect(await run(0)).toBe("answered"); // the body alone fits
    expect(await run(step)).toBe("egress.timeout"); // after 4 steps of 150 ms it does not
  });
});

describe("the fetch libraries are given", () => {
  const fetchOn = (port: number, defaults: FetchDefaults = {}) => guardedFetch(guardOn(port).guard, service, defaults);

  test("keeps each cookie and every header, and what a 304 says about the file it does not send", async () => {
    const cookies = ["a=1; Expires=Wed, 09 Jun 2027 10:18:14 GMT", "b=2, c"];
    const kept = { etag: '"v1"', "cache-control": "no-cache", "www-authenticate": 'DPoP error="use_dpop_nonce"' };
    const about = { "content-encoding": "gzip", "content-length": "77" };
    handler = (req, res) => {
      const changed = req.headers["if-none-match"] === undefined;
      const file = gzipSync("hello");
      res.writeHead(changed ? 200 : 304, {
        ...kept,
        ...about,
        "set-cookie": cookies,
        ...(changed ? { "content-length": String(file.length) } : {}),
      });
      res.end(changed ? file : undefined);
    };
    const fetch = fetchOn(http.port);
    const full = await fetch(SERVICE);
    expect(await full.text()).toBe("hello");
    expect(full.headers.getSetCookie()).toEqual(cookies);
    expect(full.headers.toJSON()).toMatchObject(kept);
    expect([full.headers.get("content-encoding"), full.headers.get("content-length")]).toEqual([null, null]);
    const unchanged = await fetch(SERVICE, { headers: { "If-None-Match": '"v1"' } });
    expect([unchanged.status, unchanged.body]).toEqual([304, null]);
    expect(unchanged.headers.getSetCookie()).toEqual(cookies);
    expect(unchanged.headers.toJSON()).toMatchObject({ ...kept, ...about });
  });

  test("refuses a limit of zero or no number instead of using the usual one", async () => {
    handler = (_req, res) => res.end("ok");
    for (const defaults of [{ timeoutMs: 0 }, { maxBytes: 0 }, { timeoutMs: Number.NaN }, { maxBytes: Number.NaN }]) {
      await expect(fetchOn(http.port, defaults)(SERVICE)).rejects.toThrow(RangeError);
    }
  });
});
