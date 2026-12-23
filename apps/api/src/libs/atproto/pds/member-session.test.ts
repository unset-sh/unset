// A write by the official client over the session our OAuth client restores: the token and the DPoP proof (RFC 9449) on
// each request are the OAuth library's. The PDS and its authorization server are a stand-in; the PDS asks for a nonce.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createOAuthClient, type SavedSession, type SavedState } from "../oauth/oauth-client.ts";
import { SCOPE } from "../oauth/scopes.ts";
import { did, identity, PDS, signingKeyset, standInServer } from "../oauth/test-oauth-server.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { createWebpUpload } from "./blob-upload.ts";
import { createPdsCall, underLease } from "./pds-call.ts";
import { applyRecordWrites } from "./repo-record.ts";

const CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
const AT = { collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" } as const;
const APPLY = `${PDS}/xrpc/com.atproto.repo.applyWrites`;
const UPLOAD = `${PDS}/xrpc/com.atproto.repo.uploadBlob`;

const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const memory = <V>() => {
  const map = new Map<string, V>();
  return {
    get: (key: string) => Promise.resolve(map.get(key)),
    set: (key: string, value: V) => Promise.resolve(void map.set(key, value)),
    del: (key: string) => Promise.resolve(void map.delete(key)),
  };
};
type Proof = { htm: string; htu: string; nonce?: string; ath?: string; jti: string };
const proofOf = (request: Request) =>
  JSON.parse(Buffer.from(String(request.headers.get("dpop")?.split(".")[1]), "base64url").toString()) as Proof;

/** A signed-in member, and each request to `method` with its proof. The PDS refuses a proof without its nonce. */
async function signedIn(method: string, answer: (token: string | null) => Response) {
  const server = standInServer();
  const seen: { token: string | null; proof: Proof; body: Buffer }[] = [];
  const resource = async (request: Request) => {
    const proof = proofOf(request);
    seen.push({
      token: request.headers.get("authorization"),
      proof,
      body: Buffer.from(await request.arrayBuffer()),
    });
    const challenge = { "www-authenticate": 'DPoP error="use_dpop_nonce"', "dpop-nonce": "nonce-1" };
    return proof.nonce === "nonce-1"
      ? answer(request.headers.get("authorization"))
      : Response.json({ error: "use_dpop_nonce" }, { status: 401, headers: challenge });
  };
  const { client } = await createOAuthClient({
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    stateStore: memory<SavedState>(),
    sessionStore: memory<SavedSession>(),
    requestLock: async (_name, work) => work(),
    fetch: (input, init) => {
      const request = new Request(input as string, init);
      return request.url === method ? resource(request) : server.answer(request);
    },
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
    log: silent,
  });
  await client.authorize(PDS, { scope: SCOPE });
  await client.callback(new URLSearchParams({ code: "code", iss: PDS, state: server.lastState }));
  const { pdsCall } = createPdsCall({
    client,
    attempt: (use) => use(),
    endSessions: () => Promise.resolve(),
    tokenSetRemains: () => Promise.resolve(true),
    log: silent,
  });
  return { pdsCall, seen };
}
const bound = { token: "DPoP at-1-0", ath: createHash("sha256").update("at-1-0").digest("base64url") };

const text = { $type: AT.collection, content: { $type: "sh.unset.md.defs#document", text: "Hello" } };
const save = (pdsCall: Parameters<typeof applyRecordWrites>[0]) =>
  applyRecordWrites(pdsCall, null, did, [{ op: "update", ...AT, record: text }], CID);

const UPDATED = [
  { $type: "com.atproto.repo.applyWrites#updateResult", uri: `at://${did}/${AT.collection}/${AT.rkey}`, cid: CID },
];

test("a commit is signed for its own address, and the PDS's nonce is answered with the same commit", async () => {
  const { pdsCall, seen } = await signedIn(APPLY, () => Response.json({ results: UPDATED }));
  expect(await save(pdsCall)).toMatchObject({ kind: "ok", value: { kind: "saved" } });
  expect(
    seen.map(({ token, proof }) => ({ token, htm: proof.htm, htu: proof.htu, ath: proof.ath, nonce: proof.nonce })),
  ).toEqual([
    { ...bound, htm: "POST", htu: APPLY, nonce: undefined },
    { ...bound, htm: "POST", htu: APPLY, nonce: "nonce-1" },
  ]);
  expect(seen[1]?.body).toEqual(seen[0]?.body as Buffer);
  expect(new Set(seen.map(({ proof }) => proof.jti)).size).toBe(2);
});

test("a commit refused for its old token is sent again with the renewed one", async () => {
  const old = { "www-authenticate": 'DPoP error="invalid_token"' };
  const { pdsCall, seen } = await signedIn(APPLY, (token) =>
    token === bound.token
      ? Response.json({ error: "invalid_token" }, { status: 401, headers: old })
      : Response.json({ results: UPDATED }),
  );
  expect(await save(pdsCall)).toMatchObject({ kind: "ok", value: { kind: "saved" } });
  expect(seen.map(({ token, proof }) => [token, proof.nonce])).toEqual([
    ["DPoP at-1-0", undefined],
    ["DPoP at-1-0", "nonce-1"],
    ["DPoP at-1-1", "nonce-1"],
  ]);
});

test.each([
  ["with the nonce it asked for", 1],
  ["with a renewed token", 2],
])("a commit the PDS refused is not sent again %s once its lease is lost", async (_what, sent) => {
  const old = { "www-authenticate": 'DPoP error="invalid_token"' };
  const { pdsCall, seen } = await signedIn(APPLY, () =>
    Response.json({ error: "invalid_token" }, { status: 401, headers: old }),
  );
  const held = underLease(pdsCall, { stillHeld: async () => seen.length < sent });
  expect(await save(held)).toMatchObject({ kind: "transient", code: "pds_unavailable" });
  expect(seen).toHaveLength(sent);
});

test.each([
  ["a 408", 408, {}],
  ["a nonce named under another status", 409, { "www-authenticate": 'DPoP error="use_dpop_nonce"' }],
  ["a nonce named in the body alone", 401, {}],
])("a commit answered with %s is not sent again", async (_what, status, more) => {
  const headers = { ...more, "dpop-nonce": "nonce-2" };
  const { pdsCall, seen } = await signedIn(APPLY, () =>
    Response.json({ error: "use_dpop_nonce" }, { status, headers }),
  );
  expect(await save(pdsCall)).toMatchObject({ kind: "transient", code: "pds_unavailable" });
  expect(seen.map(({ proof }) => proof.nonce)).toEqual([undefined, "nonce-1"]);
});

test("a file is sent whole again after the nonce", async () => {
  const blob = { $type: "blob" as const, ref: { $link: FILE }, mimeType: "image/webp", size: 3 };
  const { pdsCall, seen } = await signedIn(UPLOAD, () => Response.json({ blob }));
  expect(await createWebpUpload(pdsCall)(did, new Uint8Array([1, 2, 3]))).toEqual({ ok: true, file: blob });
  expect(seen.map(({ body }) => [...body])).toEqual([
    [1, 2, 3],
    [1, 2, 3],
  ]);
});
