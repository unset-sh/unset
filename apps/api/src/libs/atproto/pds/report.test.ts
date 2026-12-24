import { describe, expect, test } from "bun:test";
import type { Did } from "../../../shared/identity/index.ts";
import { silent } from "../../postgres/test-log.ts";
import { callsTo } from "../test-pds.ts";
import { createAccountReports } from "./report.ts";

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
