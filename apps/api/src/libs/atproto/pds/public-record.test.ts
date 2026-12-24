// A public record or file read with no session, over the egress guard that ships and a PDS stand-in on this machine: what
// each answer means, and that the official client never sees one the guard or bounded-fetch.ts refuses.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { guardedFetch, atproto, libraryFetch } from "../../egress/index.ts";
import {
  type FakeServer,
  fakeResolver,
  type Handler,
  httpsServer,
  loopbackDial,
  testCertificate,
} from "../../egress/remote.fake.ts";
import { createNetGuardWith } from "../../egress/request.ts";
import { boundAtprotoFetch, boundFileFetch } from "../bounded-fetch.ts";
import { readHostStatus } from "./host-status.ts";
import { readPublicBlob, readPublicRecord } from "./public-record.ts";

type Request = Parameters<Handler>[0];
type Reply = Parameters<Handler>[1];

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const COLLECTION = "sh.unset.actor.profile";
const PDS = new URL("https://pds.example");
const FILE_CAP = 2_000;

const tls = testCertificate();
let answer: Handler;
let server: FakeServer;
beforeAll(async () => {
  server = await httpsServer(tls, (request, response) => answer(request, response));
});
afterAll(() => server.close());
beforeEach(() => {
  server.requests.length = 0;
});

/** The two fetches the wiring gives a reader (wiring/images.ts). */
function network(timeoutMs = 5_000, fileCap = FILE_CAP) {
  const { hooks } = loopbackDial(server.port);
  const guard = createNetGuardWith(
    { internalHosts: [], allowLoopback: false, commit: "c".repeat(40), ca: tls.cert },
    { lookup: fakeResolver({ "pds.example": ["93.184.215.14"], "files.example": ["93.184.215.14"] }).lookup, ...hooks },
  );
  return {
    records: boundAtprotoFetch(libraryFetch(guard)),
    impatient: boundAtprotoFetch(guardedFetch(guard, atproto, { timeoutMs })),
    files: guardedFetch(guard, atproto, { maxBytes: fileCap }),
  };
}

const json =
  (body: unknown, status = 200) =>
  (_request: Request, response: Reply) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
const record = (value: unknown) => json({ uri: `at://${DID}/${COLLECTION}/self`, cid: CID, value });
const read = (fetch = network().records, cid?: string) => readPublicRecord(fetch, PDS, DID, COLLECTION, "self", cid);
const asked = () => server.requests.map((request) => request.url);

describe("a public record", () => {
  test("comes back as the JSON the PDS sent, a field nobody can read included", async () => {
    const value = {
      $type: COLLECTION,
      displayName: 7,
      avatar: { $type: "blob", ref: { $link: FILE }, mimeType: "image/png", size: 3 },
      other: { $bytes: "nFERjvLLiw9qm45JrqH9QTzyC2Lu1Xb4ne6+sBrCzI0", broken: { $link: "no cid" } },
    };
    answer = record(value);
    expect(await read()).toEqual({ ok: true, value, cid: CID });
  });

  test("of another type is there, and says which", async () => {
    answer = record({ $type: "sh.unset.card" });
    expect(await read()).toEqual({ ok: true, value: { $type: "sh.unset.card" }, cid: CID });
  });

  test("is asked for at the version named", async () => {
    answer = record({ $type: COLLECTION });
    await read(undefined, CID);
    expect(new URL(asked()[0] ?? "", PDS).searchParams.get("cid")).toBe(CID);
  });

  test("is asked for no longer than whoever asks waits", async () => {
    const over = new AbortController();
    answer = () => over.abort();
    const { records } = network();
    const began = performance.now();
    const answered = await readPublicRecord(records, PDS, DID, COLLECTION, "self", undefined, over.signal);
    expect([answered, performance.now() - began < 2_000]).toEqual([{ ok: false, reason: "unavailable" }, true]);
  });

  test("the PDS does not hold is not found", async () => {
    answer = json({ error: "RecordNotFound", message: "Could not locate record" }, 400);
    expect(await read()).toEqual({ ok: false, reason: "not_found" });
  });

  test("is not called missing by a server that knows no such method", async () => {
    answer = json({}, 404);
    expect(await read()).toEqual({ ok: false, reason: "failed" });
  });

  test.each([
    ["is no object", json({ uri: `at://${DID}/${COLLECTION}/self`, cid: CID, value: "text" })],
    ["is of another record", json({ uri: `at://${DID}/${COLLECTION}/other`, cid: CID, value: {} })],
    ["is of another account", json({ uri: `at://did:plc:other/${COLLECTION}/self`, cid: CID, value: {} })],
    ["has no address", json({ cid: CID, value: {} })],
    ["holds a fraction, which no record can", record({ $type: COLLECTION, ratio: 1.5 })],
    ["is no JSON", (_: Request, response: Reply) => response.end("<html>")],
  ])("whose answer %s has failed: it is neither missing nor unasked for", async (_what, answered) => {
    answer = answered;
    expect(await read()).toEqual({ ok: false, reason: "failed" });
  });

  test.each([
    ["answers 500", json({ error: "InternalServerError" }, 500)],
    ["has had too many requests", json({ error: "RateLimitExceeded" }, 429)],
    ["calls it missing under a 503", json({ error: "RecordNotFound" }, 503)],
    ["calls it missing under a 429", json({ error: "RecordNotFound" }, 429)],
    ["hangs up", (request: Request) => request.socket.destroy()],
  ])("of a PDS that %s could not be asked for", async (_what, answered) => {
    answer = answered;
    expect(await read()).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the bounds under the official client", () => {
  const BIG = JSON.stringify({ uri: "at://x", value: { text: "a".repeat(1024 * 1024) } });

  test("refuse an answer over 1 MiB, however small it travels", async () => {
    answer = (_request, response) => {
      response.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      response.end(gzipSync(BIG));
    };
    expect(await read()).toEqual({ ok: false, reason: "failed" });
    answer = (_request, response) => response.writeHead(200, { "content-type": "application/json" }).end(BIG);
    expect(await read()).toEqual({ ok: false, reason: "failed" });
  });

  test("refuse JSON nested too deep to walk", async () => {
    const deep = `${'{"a":'.repeat(150)}1${"}".repeat(150)}`;
    answer = (_request, response) =>
      response.writeHead(200, { "content-type": "application/json" }).end(`{"uri":"at://x","value":${deep}}`);
    expect(await read()).toEqual({ ok: false, reason: "failed" });
  });

  test("give up on a PDS that does not answer in time", async () => {
    answer = () => undefined;
    expect(await read(network(50).impatient)).toEqual({ ok: false, reason: "unavailable" });
  });

  test("follow no redirect", async () => {
    answer = (_request, response) =>
      response.writeHead(307, { location: "https://files.example/xrpc/com.atproto.repo.getRecord" }).end();
    expect(await read()).toEqual({ ok: false, reason: "failed" });
    expect(server.requests).toHaveLength(1);
  });

  test("send a failed read once: only the caller asks again", async () => {
    answer = json({ error: "InternalServerError" }, 503);
    await read();
    expect(server.requests).toHaveLength(1);
  });
});

describe("a public file", () => {
  const file = (fetch = network().files) => readPublicBlob(fetch, PDS, DID, FILE);
  const send = (bytes: Uint8Array, type = "image/webp") => {
    answer = (_request, response) => response.writeHead(200, { "content-type": type }).end(bytes);
  };

  test("comes back as its bytes, JSON or not", async () => {
    send(new Uint8Array([1, 2, 3]));
    expect(await file()).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) });
    send(new TextEncoder().encode("{}"), "application/json");
    expect(await file()).toEqual({ ok: true, bytes: new TextEncoder().encode("{}") });
    expect(asked()[0]).toBe(
      `/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did: DID, cid: FILE }).toString()}`,
    );
  });

  test("over the cap of its fetch was not read to its end, so nobody knows that it is the file", async () => {
    send(new Uint8Array(FILE_CAP + 1));
    expect(await file()).toEqual({ ok: false, reason: "unavailable" });
  });

  test.each([
    ["over the cap of its fetch", FILE_CAP + 1, FILE_CAP],
    ["over 1 MiB, though a file may be", 1024 * 1024 + 1, 2 * 1024 * 1024],
  ])("a failure %s says nothing of the file, which is asked for again", async (_what, length, cap) => {
    for (const status of [404, 503]) {
      answer = (_request, response) => response.writeHead(status).end(new Uint8Array(length));
      expect(await file(boundFileFetch(network(5_000, cap).files))).toEqual({ ok: false, reason: "unavailable" });
    }
  });

  test("the PDS does not hold is not found, and one it cannot send now is not", async () => {
    answer = json({ error: "BlobNotFound", message: "Blob not found" }, 400);
    expect(await file()).toEqual({ ok: false, reason: "not_found" });
    answer = json({ error: "BlobNotFound" }, 502);
    expect(await file()).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("whether a PDS serves an account", () => {
  const status = () => readHostStatus(network().records, PDS, DID);

  test("is what it says of that account", async () => {
    answer = json({ did: DID, active: false, status: "deactivated" });
    expect(await status()).toEqual({ active: false, status: "deactivated" });
    answer = json({ did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", active: true });
    expect(await status()).toBeUndefined();
  });

  test("is no where it holds no such account", async () => {
    answer = json({ error: "RepoNotFound" }, 400);
    expect(await status()).toEqual({ active: false });
  });

  test.each([
    ["a bare 400", {}, 400],
    ["a 401", { error: "AuthenticationRequired" }, 401],
    ["a 403", { error: "Forbidden" }, 403],
    ["a 404 for the method", { error: "XRPCNotSupported" }, 404],
    ["a 408", { error: "RequestTimeout" }, 408],
    ["a 429", { error: "RepoNotFound" }, 429],
    ["a 501", { error: "MethodNotImplemented" }, 501],
    ["a 503", { error: "RepoNotFound" }, 503],
  ])("is unknown after %s", async (_what, body, code) => {
    answer = json(body, code);
    expect(await status()).toBeUndefined();
  });

  test("is unknown when the connection breaks", async () => {
    answer = (request) => request.socket.destroy();
    expect(await status()).toBeUndefined();
  });
});
