// What unset reports in its own name, on the Ozone unset runs: it arrives, with unset as its reporter. The stand-in the
// unit tests use (libs/atproto/ozone.fake.ts) must take and refuse the same documents. And on a real PDS: nobody gets an
// account under unset's DID or under the site's own name.
//   bun run check:reports
// It starts its own containers and removes them. It fails, not skips, without Docker and the Postgres PGHOST names.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { Secret } from "@unset-sh/server-kit";
import { ozoneAt } from "../libs/atproto/ozone.fake.ts";
import { createAccountReports } from "../libs/atproto/pds/report.ts";
import { loadServiceIdentity, type ServiceIdentity } from "../libs/atproto/service-identity.ts";
import { callsTo } from "../libs/atproto/test-pds.ts";
import { loopbackFetch } from "../libs/egress/test-loopback.ts";
import { createServiceReports } from "../libs/ozone/service-report.ts";
import { silent } from "../libs/postgres/test-log.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Did } from "../shared/identity/index.ts";
import { REASON_TYPES } from "../shared/reports/report.ts";
import { OZONE_DID, startOzone } from "./test-ozone.ts";
import { startServers, serveContainers } from "./test-real-pds.ts";

let postgres: TestPostgres;
let ozone: Awaited<ReturnType<typeof startOzone>>;
let identity: ServiceIdentity;
/** What `https://unset.test/.well-known/did.json` answers. */
let published: object;

beforeAll(async () => {
  const made = await loadServiceIdentity("https://unset.test", new Secret(`7f${randomBytes(31).toString("hex")}`));
  if (made === undefined) throw new Error("no identity");
  identity = made;
  published = identity.document();
  postgres = await startTestPostgres();
  ozone = await startOzone(postgres, (path) =>
    path === "/.well-known/did.json" ? Response.json(published) : new Response(null, { status: 404 }),
  );
}, 300_000);
afterAll(async () => {
  await ozone?.stop();
  await postgres?.stop();
}, 60_000);

const someone = () =>
  `did:plc:${[...randomBytes(24)].map((byte) => "abcdefghijklmnopqrstuvwxyz234567"[byte % 32]).join("")}` as Did;
const reportTo = (origin: string, fetch: typeof loopbackFetch) =>
  createServiceReports({ origin, moderationDid: OZONE_DID, identity, fetch });
const about = (did: Did) => ({
  subject: { kind: "account" as const, did },
  reasonType: REASON_TYPES.childSafetyCsam,
  comment: "A check of unset's own.",
  automated: true,
});

test("a report in unset's own name arrives with unset as its reporter", async () => {
  published = identity.document();
  const did = someone();
  expect(await reportTo(ozone.url, loopbackFetch)(about(did))).toBe("filed");
  // Sent again, as when the first answer was lost: Ozone keeps both, and the second says so.
  expect(await reportTo(ozone.url, loopbackFetch)({ ...about(did), again: true })).toBe("filed");
  expect(await ozone.reportsOn(did)).toMatchObject([
    { createdBy: "did:web:unset.test", modTool: { name: "unset", meta: { isAutomated: true, sentAgain: true } } },
    {
      createdBy: "did:web:unset.test",
      event: { reportType: REASON_TYPES.childSafetyCsam, comment: "A check of unset's own." },
      modTool: { name: "unset", meta: { isAutomated: true } },
    },
  ]);
});

test("the stand-in answers each document as Ozone does", async () => {
  const whole = identity.document();
  const [service] = whole.service;
  const documents: Record<string, object> = {
    whole,
    "no handle": { ...whole, alsoKnownAs: [] },
    "no PDS": { ...whole, service: [] },
    "a PDS of another type": { ...whole, service: [{ ...service, type: "AtprotoLabeler" }] },
    "no key": { ...whole, verificationMethod: [] },
    "another's key": {
      ...whole,
      verificationMethod: [
        { ...whole.verificationMethod[0], publicKeyMultibase: "zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme" },
      ],
    },
  };
  const standIn = ozoneAt({ did: OZONE_DID, documentOf: () => published });
  const answers: Record<string, unknown> = {};
  for (const [name, document] of Object.entries(documents)) {
    published = document;
    const report = about(someone());
    answers[name] = [
      await reportTo(ozone.url, loopbackFetch)(report),
      await reportTo("http://ozone.test", standIn.fetch)(report),
    ];
  }
  expect(answers).toEqual({
    whole: ["filed", "filed"],
    "no handle": ["unavailable", "unavailable"],
    "no PDS": ["unavailable", "unavailable"],
    "a PDS of another type": ["unavailable", "unavailable"],
    "no key": ["unavailable", "unavailable"],
    "another's key": ["unavailable", "unavailable"],
  });
});

test("our PDS gives nobody unset's DID, or the site's name as a handle", async () => {
  const servers = await startServers(["own"]);
  try {
    const [pds] = servers.servers;
    if (pds === undefined) throw new Error("no PDS");
    const host = pds.handleDomain.slice(1);
    const member = await pds.newMember();
    const ask = async (method: string, authorization: string | undefined, body?: object) => {
      const response = await loopbackFetch(`${pds.url}/xrpc/${method}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", ...(authorization === undefined ? {} : { authorization }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, answer: (await response.json()) as { message?: string; token?: string } };
    };
    const query = new URLSearchParams({ aud: `did:web:${host}`, lxm: "com.atproto.server.createAccount" });
    const auth = await ask(`com.atproto.server.getServiceAuth?${query.toString()}`, member.bearer);
    expect(auth.status).toBe(200);
    const create = async (account: object, authorization?: string) => {
      const name = `m-${randomBytes(4).toString("hex")}`;
      const { status, answer } = await ask("com.atproto.server.createAccount", authorization, {
        handle: `${name}${pds.handleDomain}`,
        email: `${name}@example.invalid`,
        password: randomBytes(16).toString("hex"),
        ...account,
      });
      return [status, answer.message];
    };
    expect(await create({})).toEqual([200, undefined]);
    expect({
      "the name": await create({ handle: "unset.test" }),
      "the DID, asked by nobody": await create({ did: identity.did }),
      "the DID, asked by a member": await create({ did: identity.did }, `Bearer ${auth.answer.token ?? ""}`),
      "the name, for an account that is there": Object.values(
        await ask("com.atproto.identity.updateHandle", member.bearer, { handle: "unset.test" }),
      )[0],
    }).toEqual({
      "the name": [400, "Not a supported handle domain"],
      "the DID, asked by nobody": [401, `Missing auth to create account with did: ${identity.did}`],
      "the DID, asked by a member": [401, `Missing auth to create account with did: ${identity.did}`],
      "the name, for an account that is there": 400,
    });
  } finally {
    await servers.stop();
  }
}, 120_000);

test("a member's report tells what our PDS passes on: refused, or try later", async () => {
  const servers = await startServers(["reports"]);
  let answer = () => Response.json({});
  let asked = 0;
  const service = await serveContainers(() => {
    asked += 1;
    return answer();
  });
  try {
    const [pds] = servers.servers;
    if (pds === undefined) throw new Error("no PDS");
    const member = await pds.newMember();
    const list = async (endpoint: string | undefined) => {
      const did = someone();
      await loopbackFetch(`http://127.0.0.1:${servers.directory}/${did}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          alsoKnownAs: [],
          verificationMethods: {},
          services: endpoint === undefined ? {} : { atproto_labeler: { type: "AtprotoLabeler", endpoint } },
        }),
      });
      return did;
    };
    const send = async (moderators: Did) => {
      const report = createAccountReports(callsTo(pds.url, [member], silent), moderators, silent);
      const sent = await report(member.did, { kind: "account", did: someone() }, "spam", undefined);
      return sent.ok ? "filed" : sent.failure;
    };
    const moderators = await list(`http://host.docker.internal:${service.port}`);
    const said = async (status: number, error: string) => {
      answer = () => Response.json({ error, message: "Said by the service" }, { status });
      return send(moderators);
    };
    expect({
      "400": await said(400, "InvalidRequest"),
      "403": await said(403, "AccountTakedown"),
      "401": await said(401, "BadJwt"),
      "429": await said(429, "RateLimitExceeded"),
      "500": await said(500, "InternalServerError"),
    }).toEqual({
      "400": "failed",
      "403": "failed",
      "401": "pds_unreachable",
      "429": "pds_unreachable",
      "500": "pds_unreachable",
    });
    // Each once: a report is not sent again.
    expect(asked).toBe(5);
    expect(await send(await list(undefined))).toBe("pds_unreachable");
    expect(await send(someone())).toBe("pds_unreachable");
  } finally {
    await service.stop();
    await servers.stop();
  }
}, 300_000);
