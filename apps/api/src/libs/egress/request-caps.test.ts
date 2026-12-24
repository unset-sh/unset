// Request body caps: every policy sends at most 1 MiB unless it names more, and only three do, each
// for one call or one internal origin. Each cap is tested with what normal use sends (it fits) and one byte past it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { KEY_COPY_READ, libraryFetch } from "./library-fetch.ts";
import {
  atproto,
  atprotoBlobUpload,
  DEFAULT_REQUEST_BYTES,
  internalPolicy,
  PICTURE_HOP_BYTES,
  type Policy,
  plc,
  REQUEST_BODY_CEILING,
} from "./policies.ts";
import {
  type FakeServer,
  fakeResolver,
  httpServer,
  httpsServer,
  loopbackDial,
  testCertificate,
} from "./remote.fake.ts";
import { createNetGuardWith } from "./request.ts";
import { NetGuardError } from "./resolve.ts";

const tls = testCertificate();
const MiB = 1024 * 1024;
const PUBLIC = "93.184.215.14";
const PRIVATE = "172.20.0.9";
let http: FakeServer;
let https: FakeServer;
/** Every fake answer counts the bytes it read, so a passing case proves the whole body arrived. */
let received = 0;
/** Whether any request reached the fake with the key copy's marker, which must never leave this process. */
let seenKeyCopyHeader = false;
beforeAll(async () => {
  const count = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
    received = 0;
    if (req.headers[KEY_COPY_READ] !== undefined) seenKeyCopyHeader = true;
    req.on("data", (chunk: Buffer) => {
      received += chunk.length;
    });
    // `?answer=<n>` answers n bytes, for the response caps.
    const answer = Number(new URL(req.url ?? "/", "https://x").searchParams.get("answer") ?? Number.NaN);
    req.on("end", () => res.end(Number.isInteger(answer) ? Buffer.alloc(answer) : "ok"));
  };
  http = await httpServer(count);
  https = await httpsServer(tls, count);
});
afterAll(async () => {
  await http.close();
  await https.close();
});

function guardOn(port: number) {
  const resolver = fakeResolver({
    review: [PRIVATE],
    objects: [PRIVATE],
    "pds-admin": [PRIVATE],
    "bsky.social": [PUBLIC],
  });
  return createNetGuardWith(
    { internalHosts: [], allowLoopback: false, commit: "c".repeat(40), ca: tls.cert },
    { lookup: resolver.lookup, ...loopbackDial(port).hooks },
  );
}

async function send(policy: Policy, url: string, bytes: number): Promise<string> {
  const guard = guardOn(url.startsWith("https:") ? https.port : http.port);
  try {
    const res = await guard.request(policy, { url, method: "POST", body: new Uint8Array(bytes), timeoutMs: 30_000 });
    return res.status === 200 && received === bytes ? "sent" : `status ${res.status}, ${received} bytes`;
  } catch (error) {
    if (error instanceof NetGuardError) return error.code;
    throw error;
  }
}

describe("request body caps", () => {
  test("caps.default_unchanged: every other policy still sends at most 1 MiB", async () => {
    expect(DEFAULT_REQUEST_BYTES).toBe(MiB);
    for (const policy of [atproto, plc, internalPolicy("pds-admin", ["http://pds-admin:8080"])])
      expect(policy.requestBytes).toBeUndefined();
    expect(await send(internalPolicy("pds-admin", ["http://pds-admin:8080"]), "http://pds-admin:8080/x", MiB)).toBe(
      "sent",
    );
    expect(await send(internalPolicy("pds-admin", ["http://pds-admin:8080"]), "http://pds-admin:8080/x", MiB + 1)).toBe(
      "egress.too_large",
    );
  });

  test("caps.review: a 60,000,000-byte upload reaches review; past 66 MiB is refused", async () => {
    const policy = internalPolicy("review", ["http://review:8080"], REQUEST_BODY_CEILING);
    expect(policy).toEqual({
      name: "review",
      kind: "internal",
      origins: ["http://review:8080"],
      requestBytes: 66 * MiB,
    });
    expect(await send(policy, "http://review:8080/v1/process", 60_000_000)).toBe("sent");
    expect(await send(policy, "http://review:8080/v1/process", 66 * MiB)).toBe("sent");
    expect(await send(policy, "http://review:8080/v1/process", 66 * MiB + 1)).toBe("egress.too_large");
  });

  test("caps.object_store: a 5,000,000-byte main version is stored; past 5 MiB is refused", async () => {
    const policy = internalPolicy("object-store", ["http://objects:8333"], PICTURE_HOP_BYTES);
    expect(policy.requestBytes).toBe(5 * MiB);
    expect(await send(policy, "http://objects:8333/unset-private/drafts/k", 5_000_000)).toBe("sent");
    expect(await send(policy, "http://objects:8333/unset-private/drafts/k", 5 * MiB + 1)).toBe("egress.too_large");
  });

  test("caps.blob_upload: uploadBlob alone carries 5 MiB; any other atproto call keeps 1 MiB", async () => {
    expect(atprotoBlobUpload).toEqual({ name: "atproto-upload", kind: "public", requestBytes: 5 * MiB });
    const fetch = libraryFetch(guardOn(https.port));
    const post = async (path: string, bytes: number, method = "POST") => {
      try {
        const res = await fetch(`https://bsky.social${path}`, { method, body: new Uint8Array(bytes) });
        return res.status === 200 && received === bytes ? "sent" : `status ${res.status}`;
      } catch (error) {
        return error instanceof NetGuardError ? error.code : String(error);
      }
    };
    const UPLOAD = "/xrpc/com.atproto.repo.uploadBlob";
    expect(await post(UPLOAD, 5_000_000)).toBe("sent");
    expect(await post(UPLOAD, 5 * MiB + 1)).toBe("egress.too_large");
    expect(await post("/xrpc/com.atproto.repo.createRecord", MiB + 1)).toBe("egress.too_large");
    expect(await post(`${UPLOAD}/extra`, MiB + 1)).toBe("egress.too_large");
    expect(await post(`/x${UPLOAD}`, MiB + 1)).toBe("egress.too_large");
  });

  test("caps.space_blob: a getBlob answers up to the largest picture, the key copy's up to 5 MiB, and any other keeps 1 MiB", async () => {
    const fetch = libraryFetch(guardOn(https.port));
    const get = async (path: string, bytes: number, keyCopy = false) => {
      try {
        const headers = keyCopy ? { [KEY_COPY_READ]: "1" } : undefined;
        const res = await fetch(`https://bsky.social${path}?answer=${bytes}`, { method: "GET", headers });
        return (await res.arrayBuffer()).byteLength === bytes ? "read" : `status ${res.status}`;
      } catch (error) {
        return error instanceof NetGuardError ? error.code : String(error);
      }
    };
    const BLOB = "/xrpc/com.atproto.space.getBlob";
    expect(await get(BLOB, 5 * MiB, true)).toBe("read");
    expect(await get(BLOB, 5 * MiB + 1, true)).toBe("egress.too_large");
    // 1,500,000 bytes, and 16 KiB for what a server's compression may add to it.
    expect(await get(BLOB, 1_500_000 + 16 * 1024)).toBe("read");
    expect(await get(BLOB, 1_500_000 + 16 * 1024 + 1)).toBe("egress.too_large");
    for (const other of ["space.getRecord", "space.listRecords", "repo.getRecord", "sync.getBlob"])
      for (const keyCopy of [false, true])
        expect(await get(`/xrpc/com.atproto.${other}`, MiB + 1, keyCopy)).toBe("egress.too_large");
    expect(await get(`${BLOB}/extra`, MiB + 1)).toBe("egress.too_large");
    expect(await get(`/x${BLOB}`, MiB + 1)).toBe("egress.too_large");
    expect(seenKeyCopyHeader).toBe(false);
  });

  test("caps.ceiling: no policy may name more than 66 MiB, however it is built", async () => {
    expect(REQUEST_BODY_CEILING).toBe(66 * MiB);
    expect(() => internalPolicy("x", ["http://x:1"], 66 * MiB + 1)).toThrow(RangeError);
    expect(() => internalPolicy("x", ["http://x:1"], 0)).toThrow(RangeError);
    expect(() => internalPolicy("x", ["http://x:1"], 1.5)).toThrow(RangeError);
    const handBuilt: Policy = {
      name: "x",
      kind: "internal",
      origins: ["http://review:8080"],
      requestBytes: 66 * MiB + 1,
    };
    await expect(guardOn(http.port).request(handBuilt, { url: "http://review:8080/" })).rejects.toThrow(RangeError);
  });
});
