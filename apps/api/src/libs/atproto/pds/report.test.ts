// A member's report through the real pdsCall and the real @atproto/api client; the OAuth session is a fake.
// ../pds-contract.check.ts sends one to a real Ozone.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { silent } from "../../postgres/test-log.ts";
import { callsTo } from "../test-pds.ts";
import { createPdsCall } from "./pds-call.ts";
import type { PdsCall } from "./repo-record.ts";
import { createAccountReports } from "./report.ts";

const REPORTER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const ABOUT = { kind: "account", did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did } as const;
const OZONE = "did:plc:cccccccccccccccccccccccc" as Did;

/** Sends one report to a PDS that answers `answer`; `grantLeft`: the member's token set is still stored. */
async function sent(answer: () => Response, grantLeft = true) {
  const requests: { url: string; proxy: string | null; body: unknown }[] = [];
  const warned: unknown[][] = [];
  const calls: { ctx: Parameters<PdsCall>[0]; opts: Parameters<PdsCall>[3]; at: number }[] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (...line) => warned.push(line),
    error: () => undefined,
    logError: () => undefined,
  };
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () => ({
        async fetchHandler(url: string, init: RequestInit) {
          requests.push({
            url,
            proxy: new Headers(init.headers).get("atproto-proxy"),
            body: await new Response(init.body).json(),
          });
          return answer();
        },
      }),
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: async () => grantLeft,
    log,
  });
  const watched: PdsCall = (ctx, did, op, opts) => {
    calls.push({ ctx, opts, at: performance.now() });
    return pdsCall(ctx, did, op, opts);
  };
  const outcome = await createAccountReports(watched, OZONE, log)(REPORTER, ABOUT, "spam", "a comment");
  return { outcome, requests, calls, warned: warned.filter(([event]) => event === "report.failed") };
}

const refused = (status: number, error: string) => () => Response.json({ error, message: error }, { status });

test("a report goes to the moderation service once, with 15 seconds for all of it", async () => {
  const taken = {
    id: 1,
    reasonType: "com.atproto.moderation.defs#reasonSpam",
    subject: { $type: "com.atproto.admin.defs#repoRef", did: ABOUT.did },
    reportedBy: REPORTER,
    createdAt: "2026-12-24T00:00:00.000Z",
  };
  const { outcome, requests, calls, warned } = await sent(() => Response.json(taken));
  expect(outcome).toEqual({ ok: true });
  expect(requests).toEqual([
    {
      url: "/xrpc/com.atproto.moderation.createReport",
      proxy: `${OZONE}#atproto_labeler`,
      body: { reasonType: taken.reasonType, subject: taken.subject, reason: "a comment" },
    },
  ]);
  expect(calls.map(({ opts }) => opts)).toEqual([{ idempotent: false }]);
  const [call] = calls;
  expect(call?.ctx?.deadline.aborted).toBe(false);
  expect((call?.ctx?.deadlineAt ?? 0) - (call?.at ?? 0)).toBeWithin(14_000, 15_001);
  expect(warned).toEqual([]);
});

// Moderators would see a second one as another report, and the first may have arrived.
test.each([
  [
    "a server that is away",
    refused(503, "Unavailable"),
    true,
    "pds_unreachable",
    { kind: "transient", reason: "pds_unavailable" },
  ],
  [
    "too many requests",
    refused(429, "RateLimitExceeded"),
    true,
    "pds_unreachable",
    { kind: "transient", reason: "pds_rate_limited" },
  ],
  ["a sign-in that is over", refused(401, "InvalidToken"), false, "session_ended", { kind: "auth_dead" }],
  [
    "a sign-in without the permission",
    refused(403, "ScopeMissingError"),
    true,
    "scope_missing",
    { kind: "scope_missing" },
  ],
  [
    "a report too large for the server",
    refused(413, "PayloadTooLarge"),
    true,
    "failed",
    { kind: "rejected", reason: "PayloadTooLarge", status: 413 },
  ],
] as const)("%s: says so, and is asked once", async (_what, answer, grantLeft, failure, line) => {
  const { outcome, requests, warned } = await sent(answer, grantLeft);
  expect(outcome).toEqual({ ok: false, failure });
  expect(requests).toHaveLength(1);
  expect(warned).toEqual([["report.failed", line]]);
});

const ME = `did:plc:${"m".repeat(24)}` as Did;
const SPAMMER = `did:plc:${"s".repeat(24)}` as Did;
const MODERATORS = "did:web:mod.unset.test" as Did;

/** A member's report, answered with `answer`, and how often the PDS was asked. */
async function reported(answer: () => Response | Promise<Response>) {
  let asked = 0;
  const pdsCall = callsTo("https://pds.test", [{ did: ME, bearer: "Bearer x" }], silent, async () => {
    asked += 1;
    return answer();
  });
  const outcome = await createAccountReports(pdsCall, MODERATORS, silent)(
    ME,
    { kind: "account", did: SPAMMER },
    "spam",
    undefined,
  );
  return { outcome, asked };
}
const named = (status: number, error: string, message: string) => () => Response.json({ error, message }, { status });

describe("a member's report", () => {
  // Ozone 0.10.9 api/report/createReport.js, mod-service/subject.js; @atproto/pds 0.6.0 answers a body it cannot read so.
  test.each([
    [400, "InvalidRequest", "Invalid subject"],
    [403, "AccountTakedown", "Report not accepted from takendown account"],
    [403, "Forbidden", "You cannot appeal this report"],
    [413, "PayloadTooLarge", "request entity too large"],
  ])("that is refused with %d %s has failed, and is sent once", async (status, error, message) => {
    expect(await reported(named(status, error, message))).toEqual({
      outcome: { ok: false, failure: "failed" },
      asked: 1,
    });
  });

  test.each([
    ["a server error", named(500, "InternalServerError", "Internal Server Error")],
    ["a moderation service that is down", named(502, "UpstreamFailure", "Upstream service unreachable")],
    ["too many at once", named(429, "RateLimitExceeded", "Rate Limit Exceeded")],
    // @atproto/pds 0.6.0 pipethrough.js: its lookup of our moderation service failed, which says nothing of the report.
    ["a lookup that failed", named(400, "InvalidRequest", "could not resolve proxy did")],
    ["a lookup with no address", named(400, "InvalidRequest", "could not resolve proxy did service url")],
    ["a proxy's own page", () => new Response("<h1>Bad Request</h1>", { status: 400 })],
    ["no answer", () => Promise.reject(new Error("timed out"))],
  ])("that met %s can be sent later, and is sent once", async (_what, answer) => {
    expect(await reported(answer)).toEqual({ outcome: { ok: false, failure: "pds_unreachable" }, asked: 1 });
  });
});
