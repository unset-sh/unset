// The services the API's unit tests fake, asked the same calls for real: the PDS's repo, blob and identity methods, the
// PLC directory's DID documents, and Ozone's reports and labels. Each JSON answer must sit inside its output lexicon
// (@atproto/api's lexicons), and the API's own adapters must read it. docs/testing.md lists each fake and this check.
// It runs as spaces.check.ts does, in the API image on network `pds` once up.sh is done, and fails, not skips, without
// the stack. OZONE_URL and OZONE_DID default to the chatbrowser stack's Ozone.
import { expect, test } from "bun:test";
import { jsonToLex, lexicons } from "@atproto/api";
import { createOzoneCheck } from "../ozone/index.ts";
import { createAccountReports } from "./pds/report.ts";
import { newAccount, pdsCall, PDS, PLC } from "./accounts.check.ts";
import { parseDidDoc } from "../../domains/identity/did-doc.ts";
import { parseDid } from "../../domains/identity/syntax.ts";
import { createLogger } from "../../shared/log/index.ts";

const OZONE_URL = process.env.OZONE_URL ?? "http://ozone:3000";
const OZONE_DID = parseDid(process.env.OZONE_DID ?? "did:web:ozone.local.unset.sh");
if (OZONE_DID === null) throw new Error("OZONE_DID is not a DID");
const NOTE = "sh.unset.test.note";
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

async function xrpc(nsid: string, init: { bearer?: string; query?: Record<string, string>; body?: unknown }) {
  const url = new URL(`/xrpc/${nsid}`, PDS);
  for (const [key, value] of Object.entries(init.query ?? {})) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method: init.body === undefined ? "GET" : "POST",
    headers: {
      ...(init.bearer === undefined ? {} : { authorization: init.bearer }),
      ...(init.body instanceof Uint8Array ? { "content-type": "image/png" } : { "content-type": "application/json" }),
    },
    ...(init.body === undefined
      ? {}
      : { body: init.body instanceof Uint8Array ? init.body : JSON.stringify(init.body) }),
  });
  expect(response.status, `${nsid} answered ${response.status}`).toBe(200);
  return response;
}

async function answer(nsid: string, init: Parameters<typeof xrpc>[1]): Promise<Record<string, unknown>> {
  const body = (await (await xrpc(nsid, init)).json()) as Record<string, unknown>;
  lexicons.assertValidXrpcOutput(nsid, jsonToLex(body));
  return body;
}

// sh.unset.test.note has no published lexicon, so the PDS is told not to validate the record itself.
const note = (text: string) => ({ $type: NOTE, text, createdAt: new Date().toISOString() });

test("the PDS answers the repo and blob calls inside their output lexicons", async () => {
  const { did, bearer } = await newAccount();
  const blob = await answer("com.atproto.repo.uploadBlob", { bearer, body: PNG });
  const ref = (blob.blob as { ref: { $link: string } }).ref.$link;

  const put = await answer("com.atproto.repo.putRecord", {
    bearer,
    body: { repo: did, collection: NOTE, rkey: "a", validate: false, record: { ...note("put"), picture: blob.blob } },
  });
  const got = await answer("com.atproto.repo.getRecord", { query: { repo: did, collection: NOTE, rkey: "a" } });
  expect(got).toMatchObject({ uri: put.uri, cid: put.cid, value: { text: "put" } });

  const created = await answer("com.atproto.repo.createRecord", {
    bearer,
    body: { repo: did, collection: NOTE, validate: false, record: note("created") },
  });
  await answer("com.atproto.repo.applyWrites", {
    bearer,
    body: {
      repo: did,
      validate: false,
      writes: [
        { $type: "com.atproto.repo.applyWrites#create", collection: NOTE, rkey: "b", value: note("applied") },
        { $type: "com.atproto.repo.applyWrites#delete", collection: NOTE, rkey: String(created.uri).split("/").pop() },
      ],
    },
  });
  await answer("com.atproto.repo.deleteRecord", { bearer, body: { repo: did, collection: NOTE, rkey: "b" } });

  const bytes = await xrpc("com.atproto.sync.getBlob", { query: { did, cid: ref } });
  expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(PNG);
}, 60_000);

test("the PDS resolves a handle and the PLC directory answers a DID document the API reads", async () => {
  const { did, handle } = await newAccount();
  expect(await answer("com.atproto.identity.resolveHandle", { query: { handle } })).toEqual({ did });
  await answer("com.atproto.server.describeServer", {});

  const response = await fetch(new URL(`/${did}`, PLC));
  expect(response.status).toBe(200);
  const doc = parseDidDoc(await response.json(), did);
  expect(doc?.pds?.hostname).toBe(new URL(PDS).hostname);
  expect(doc?.signingKeyMultibase).toBeString();
  expect(doc?.rawAlsoKnownAs).toContain(`at://${handle}`);
}, 60_000);

test("Ozone takes a member's report through their PDS and answers the picture check", async () => {
  const [reporter, subject] = [await newAccount(), await newAccount()];
  const log = createLogger({ service: "backend", commit: "0".repeat(40), env: "test", write: () => {} });
  const report = createAccountReports(pdsCall, OZONE_DID, log);
  expect(await report(reporter.did, { kind: "account", did: subject.did }, "spam", "contract check")).toEqual({
    ok: true,
  });

  const labels = await fetch(
    `${OZONE_URL}/xrpc/com.atproto.label.queryLabels?${new URLSearchParams({ uriPatterns: subject.did }).toString()}`,
  );
  expect(labels.status).toBe(200);
  lexicons.assertValidXrpcOutput("com.atproto.label.queryLabels", await labels.json());
  const check = createOzoneCheck({ origin: OZONE_URL, source: OZONE_DID, fetch: (input, init) => fetch(input, init) });
  expect(await check(subject.did, new Uint8Array())).toBe("clear");
}, 60_000);
