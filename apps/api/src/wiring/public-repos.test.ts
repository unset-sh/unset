// What the page job makes of a public repo's answer, over the fetch it is wired with and a PDS stand-in on this
// machine: one nested too deep to walk is no answer, whether it says yes or no.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Did } from "../shared/identity/index.ts";
import { createCardRepo } from "../libs/atproto/pds/card-repo.ts";
import { readWithoutGrant } from "../libs/atproto/pds/page-store.ts";
import {
  type FakeServer,
  fakeResolver,
  httpsServer,
  loopbackDial,
  testCertificate,
} from "../libs/egress/remote.fake.ts";
import { createNetGuardWith } from "../libs/egress/request.ts";
import { wirePublicRepos } from "./public-repos.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const PAGE = { $type: "sh.unset.actor.page", visibility: "public" };
const FLAT = "1";
const DEEP = `${'{"a":'.repeat(150)}1${"}".repeat(150)}`;

const tls = testCertificate();
let answer: { readonly status: number; readonly body: string };
let server: FakeServer;
beforeAll(async () => {
  server = await httpsServer(tls, (_request, response) =>
    response.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body),
  );
});
afterAll(() => server.close());

/** The PDS answers `body` with one more field, `more`. */
const answers = (status: number, body: object, more: string) => {
  answer = { status, body: `${JSON.stringify(body).slice(0, -1)},"more":${more}}` };
};

function worker() {
  const { hooks } = loopbackDial(server.port);
  const guard = createNetGuardWith(
    { internalHosts: [], allowLoopback: false, commit: "c".repeat(40), ca: tls.cert },
    { lookup: fakeResolver({ "pds.example": ["93.184.215.14"] }).lookup, ...hooks },
  );
  const { publicRepos, hostStatus } = wirePublicRepos(guard, { pdsOf: async () => new URL("https://pds.example") });
  const grantEnded = createCardRepo(async () => ({ kind: "auth_dead" }));
  return { page: () => readWithoutGrant(grantEnded, publicRepos).loadPage(DID), account: () => hostStatus(DID) };
}
const unread = { ok: false, failure: "session_ended" } as const;

test("a page is read, and one nested too deep is unread", async () => {
  const { page } = worker();
  const held = { uri: `at://${DID}/sh.unset.actor.page/self`, cid: CID, value: PAGE };
  answers(200, held, FLAT);
  expect(await page()).toEqual({ ok: true, value: PAGE, cid: CID });
  answers(200, held, DEEP);
  expect(await page()).toEqual(unread);
});

test("a page the repo does not hold is none, and an error nested too deep does not say so", async () => {
  const { page } = worker();
  answers(400, { error: "RecordNotFound" }, FLAT);
  expect(await page()).toEqual({ ok: true, value: null });
  answers(400, { error: "RecordNotFound" }, DEEP);
  expect(await page()).toEqual(unread);
});

test("an account is inactive when its PDS says so, and not by an answer nested too deep", async () => {
  const { account } = worker();
  answers(200, { did: DID, active: false }, FLAT);
  expect(await account()).toEqual({ active: false });
  answers(200, { did: DID, active: false }, DEEP);
  expect(await account()).toBeUndefined();
  answers(400, { error: "RepoNotFound" }, DEEP);
  expect(await account()).toBeUndefined();
});
