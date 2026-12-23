// The member's own repo over the official client, the egress guard that ships and a PDS stand-in on this machine. The
// session is a fake that adds a credential, as an OAuth session does (wiring/member-repo.integration.test.ts has the
// real one).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import type { Did } from "../../../domains/identity/index.ts";
import { libraryFetch } from "../../egress/index.ts";
import {
  type FakeServer,
  fakeResolver,
  type Handler,
  httpsServer,
  loopbackDial,
  testCertificate,
} from "../../egress/remote.fake.ts";
import { createNetGuardWith } from "../../egress/request.ts";
import { boundAtprotoFetch } from "../bounded-fetch.ts";
import { createWebpUpload } from "./blob-upload.ts";
import { type CallOpts, createPdsCall } from "./pds-call.ts";
import { loadRecord, saveRecord } from "./repo-record.ts";

type Request = Parameters<Handler>[0];
type Reply = Parameters<Handler>[1];

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const AT = { collection: "sh.unset.actor.profile", rkey: "self" } as const;
const GET = "/xrpc/com.atproto.repo.getRecord";
const PUT = "/xrpc/com.atproto.repo.putRecord";
const UPLOAD = "/xrpc/com.atproto.repo.uploadBlob";

type Sent = {
  path: string;
  host: string | undefined;
  credential: string | undefined;
  type: string | undefined;
  body: Buffer;
};
type Answer = (response: Reply, request: Request) => void;

const tls = testCertificate();
const sent: Sent[] = [];
let answers: Record<string, Answer> = {};
let server: FakeServer;
beforeAll(async () => {
  server = await httpsServer(tls, (request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const path = (request.url ?? "").replace(/\?.*/, "");
      const { host, authorization, "content-type": type } = request.headers;
      sent.push({ path, host, credential: authorization, type, body: Buffer.concat(parts) });
      answers[path]?.(response, request);
    });
  });
});
afterAll(() => server.close());
beforeEach(() => {
  sent.length = 0;
  answers = {};
});
const sentTo = (path: string) => sent.filter((request) => request.path === path);

const json =
  (body: unknown, status = 200): Answer =>
  (response) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
const stored = (value: unknown, cid: string | undefined = CID) =>
  json({ uri: `at://${DID}/${AT.collection}/self`, cid, value });
const saved = json({ uri: `at://${DID}/${AT.collection}/self`, cid: CID, commit: { cid: CID, rev: "3jzfcijpj2z2a" } });

function member(callTimeoutMs = 5_000) {
  const { hooks } = loopbackDial(server.port);
  const guard = createNetGuardWith(
    { internalHosts: [], allowLoopback: false, commit: "c".repeat(40), ca: tls.cert },
    { lookup: fakeResolver({ "pds.example": ["93.184.215.14"], "files.example": ["93.184.215.14"] }).lookup, ...hooks },
  );
  const fetch = boundAtprotoFetch(libraryFetch(guard));
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () => ({
        fetchHandler: (path: string, init: RequestInit) => {
          const headers = new Headers(init.headers);
          headers.set("authorization", "DPoP member");
          return fetch(new URL(path, "https://pds.example"), { ...init, headers });
        },
      }),
    },
    attempt: (use) => use(),
    endSessions: async () => undefined,
    tokenSetRemains: async () => true,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined },
    callTimeoutMs,
  });
  return {
    pdsCall,
    load: () => loadRecord(pdsCall, null, DID, AT),
    save: (record: Record<string, unknown> = { $type: AT.collection, displayName: "Alice" }) =>
      saveRecord(pdsCall, null, DID, AT, () => ({ ok: true, record })),
    upload: createWebpUpload(pdsCall),
  };
}
const unavailable = { kind: "transient", code: "pds_unavailable" } as const;

describe("a record of the member's own", () => {
  test("is read as the JSON the PDS sent and written back with its file unchanged", async () => {
    const avatar = { $type: "blob", ref: { $link: FILE }, mimeType: "image/png", size: 3 };
    answers = { [GET]: stored({ $type: AT.collection, avatar, createdAt: "not a date" }), [PUT]: saved };
    const { load, save } = member();
    expect(await load()).toEqual({
      kind: "ok",
      value: { value: { $type: AT.collection, avatar, createdAt: "not a date" }, cid: CID },
    });
    expect(await save({ $type: AT.collection, avatar })).toEqual({
      kind: "ok",
      value: { kind: "saved", cid: CID, rev: "3jzfcijpj2z2a" },
    });
    expect(JSON.parse(String(sentTo(PUT)[0]?.body))).toEqual({
      repo: DID,
      ...AT,
      record: { $type: AT.collection, avatar },
      swapRecord: CID,
    });
  });

  test("the PDS does not hold is null, and its first save says there must be none", async () => {
    answers = { [GET]: json({ error: "RecordNotFound", message: "none" }, 400), [PUT]: saved };
    const { load, save } = member();
    expect(await load()).toEqual({ kind: "ok", value: null });
    await save();
    expect(JSON.parse(String(sentTo(PUT)[0]?.body))).toMatchObject({ swapRecord: null });
  });

  test("called missing by a server that failed is not missing, and nothing is written over it", async () => {
    answers = { [GET]: json({ error: "RecordNotFound" }, 503), [PUT]: saved };
    const { load, save } = member();
    expect(await load()).toEqual(unavailable);
    expect(await save()).toEqual(unavailable);
    expect(sentTo(PUT)).toEqual([]);
  });

  test("that came without its CID is not written over", async () => {
    answers = {
      [GET]: json({ uri: `at://${DID}/${AT.collection}/self`, value: { $type: AT.collection } }),
      [PUT]: saved,
    };
    expect(await member().save()).toEqual({ ...unavailable, wroteNothing: "not_sent" });
    expect(sentTo(PUT)).toEqual([]);
  });

  test("changed meanwhile is a conflict", async () => {
    answers = { [GET]: stored({}), [PUT]: json({ error: "InvalidSwap", message: "Record was at another CID" }, 400) };
    expect(await member().save()).toEqual({ kind: "ok", value: { kind: "conflict" } });
    expect(sentTo(PUT)).toHaveLength(1);
  });

  test("the grant does not cover is a missing scope, which it names", async () => {
    const scope = "repo:sh.unset.actor.profile?action=update";
    answers = {
      [GET]: stored({}),
      [PUT]: json({ error: "ScopeMissingError", message: `Missing required scope "${scope}"` }, 403),
    };
    expect(await member().save()).toEqual({ kind: "scope_missing", scope });
  });
});

describe("a write whose answer is lost is sent once", () => {
  test.each<[string, Answer]>([
    ["the PDS hangs up", (_response, request) => request.socket.destroy()],
    ["the PDS never answers", () => undefined],
    ["the PDS fails", json({ error: "InternalServerError" }, 500)],
    ["the PDS answers what no PDS does", json({ ok: true })],
    ["a named 408 comes back", json({ error: "RequestTimeout" }, 408)],
    ["a 5xx names a refused swap", json({ error: "InvalidSwap" }, 502)],
    ["a 401 names a nonce and brings none", json({ error: "use_dpop_nonce" }, 401)],
  ])("when %s", async (_what, answer) => {
    answers = { [GET]: stored({}), [PUT]: answer };
    expect(await member(300).save()).toMatchObject(unavailable);
    expect(sentTo(PUT)).toHaveLength(1);
  });
});

describe("the bounds under the official client", () => {
  test("a redirect is not followed, so no credential reaches another origin", async () => {
    answers = {
      [GET]: stored({}),
      [PUT]: (response) => response.writeHead(307, { location: `https://files.example${PUT}` }).end(),
    };
    expect(await member().save()).toEqual(unavailable);
    expect(sent.map(({ path, host, credential }) => [path, host, credential])).toEqual([
      [GET, "pds.example", "DPoP member"],
      [PUT, "pds.example", "DPoP member"],
    ]);
  });

  test("an answer over 1 MiB once decoded is refused", async () => {
    answers = {
      [GET]: (response) =>
        response
          .writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" })
          .end(gzipSync(JSON.stringify({ uri: `at://${DID}/a.b.c/self`, value: { text: "a".repeat(1024 * 1024) } }))),
    };
    expect(await member().load()).toEqual(unavailable);
  });

  test("JSON nested too deep to walk is refused", async () => {
    const deep = `${'{"a":'.repeat(150)}1${"}".repeat(150)}`;
    answers = {
      [GET]: (response) =>
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(`{"uri":"at://${DID}/a.b.c/self","value":${deep}}`),
    };
    expect(await member().load()).toEqual(unavailable);
  });

  test("a call that was stopped sends nothing further", async () => {
    answers = { [GET]: stored({}) };
    const stop = new AbortController();
    const opts: CallOpts = { idempotent: true, stop: stop.signal };
    const { pdsCall } = member();
    const read = await pdsCall(
      null,
      DID,
      async (_xrpc, client) => {
        await client.getRecord(AT.collection, "self");
        stop.abort();
        return client.getRecord(AT.collection, "self");
      },
      opts,
    );
    expect(read).toEqual(unavailable);
    expect(sentTo(GET)).toHaveLength(1);
  });
});

describe("an operation nobody waits for any more", () => {
  test("sends no further request, though it goes on", async () => {
    const [answered, ended] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    answers = { [GET]: (response, request) => void answered.promise.then(() => stored({})(response, request)) };
    const again = () => undefined;
    const read = await member(100).pdsCall(
      null,
      DID,
      async (_xrpc, client) => {
        await client.getRecord(AT.collection, "self").catch(again);
        await client.getRecord(AT.collection, "self").catch(again);
        ended.resolve();
      },
      { idempotent: false },
    );
    expect(read).toEqual(unavailable);
    answered.resolve();
    await ended.promise;
    expect(sentTo(GET)).toHaveLength(1);
  });
});

describe("a file of the member's own", () => {
  const webp = new Uint8Array([1, 2, 3]);

  test("is sent as its bytes and type and answers the blob's JSON", async () => {
    const blob = { $type: "blob" as const, ref: { $link: FILE }, mimeType: "image/webp", size: 3 };
    answers = { [UPLOAD]: json({ blob }) };
    expect(await member().upload(DID, webp)).toEqual({ ok: true, file: blob });
    expect(sent.map(({ type, body }) => ({ type, body: [...body] }))).toEqual([
      { type: "image/webp", body: [1, 2, 3] },
    ]);
  });

  test("the PDS finds too large has failed", async () => {
    answers = { [UPLOAD]: json({ error: "PayloadTooLarge" }, 413) };
    expect(await member().upload(DID, webp)).toEqual({ ok: false, failure: "failed" });
  });

  test("is not sent again when the connection breaks, since nothing tells whether it arrived", async () => {
    answers = { [UPLOAD]: (_response, request) => request.socket.destroy() };
    expect(await member().upload(DID, webp)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(sentTo(UPLOAD)).toHaveLength(1);
  });

  test("is sent again after a 5xx, since the same bytes are the same file", async () => {
    answers = { [UPLOAD]: json({ error: "InternalServerError" }, 500) };
    expect(await member().upload(DID, webp)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(sentTo(UPLOAD)).toHaveLength(2);
  });
});
