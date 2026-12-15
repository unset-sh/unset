// The visitor report route: what it files with Ozone in unset's name, and its refusals.
import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import type { ServiceReport } from "../../domains/moderation/report.ts";
import { internalApi } from "../../server/http/internal-api.ts";
import { testDeps, WEB_ORIGIN } from "../../server/http/test-deps/index.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CARD = `at://${OWNER}/sh.unset.card/3jzfcijpj2z2a`;

function app(answer: "filed" | "unavailable" | "refused" = "filed", overrides: Record<string, unknown> = {}) {
  const filed: ServiceReport[] = [];
  const api = internalApi(
    testDeps({
      serviceReports: async (report: ServiceReport) => (filed.push(report), answer),
      recordVersion: async () => "bafyreicid",
      ...overrides,
    }),
  );
  return { filed, api };
}

const post = (body: unknown) =>
  new Request("http://backend/visitor-reports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /visitor-reports", () => {
  test("files a public record in unset's name with the visitor's contact and words", async () => {
    const { api, filed } = app();
    const response = await api.handle(
      post({
        subject: CARD,
        reason: "child_safety",
        details: "  hurts kids ",
        contact: "me@example.org",
      }),
    );
    expect(response.status).toBe(201);
    expect(filed).toEqual([
      {
        subject: { kind: "record", uri: CARD, cid: "bafyreicid" },
        reasonType: "tools.ozone.report.defs#reasonChildSafetyOther",
        comment: "Filed by unset for a signed-out visitor.\nContact: me@example.org\nDetails: hurts kids",
        automated: false,
      },
    ]);
  });

  test("files an account, with no contact", async () => {
    const { api, filed } = app();
    expect((await api.handle(post({ subject: OWNER, reason: "spam" }))).status).toBe(201);
    expect(filed[0]?.subject).toEqual({ kind: "account", did: OWNER });
    expect(filed[0]?.comment).toBe("Filed by unset for a signed-out visitor.\nNo contact given.");
  });

  test("refuses what names nothing, a bad address, and a cookie from another origin", async () => {
    const { api, filed } = app();
    expect((await api.handle(post({ subject: `at://${OWNER}/nope`, reason: "spam" }))).status).toBe(400);
    expect((await api.handle(post({ subject: OWNER, reason: "spam", contact: "not an address" }))).status).toBe(422);
    expect((await api.handle(post({ subject: OWNER, reason: "made_up" }))).status).toBe(422);
    const forged = post({ subject: OWNER, reason: "spam" });
    forged.headers.set("cookie", "s=1");
    forged.headers.set("origin", "https://evil.test");
    expect((await api.handle(forged)).status).toBe(403);
    expect(filed).toEqual([]);
  });

  test("answers unavailable without a moderation service or when Ozone is down, failed when Ozone refuses", async () => {
    expect(
      (await app("filed", { serviceReports: undefined }).api.handle(post({ subject: OWNER, reason: "spam" }))).status,
    ).toBe(503);
    expect((await app("unavailable").api.handle(post({ subject: OWNER, reason: "spam" }))).status).toBe(503);
    expect((await app("refused").api.handle(post({ subject: OWNER, reason: "spam" }))).status).toBe(502);
  });
});

describe("POST /reports", () => {
  const ME = "did:plc:mmmmmmmmmmmmmmmmmmmmmmmm" as Did;
  type Sent = [Did, unknown, string, string | undefined];

  function member(options: { session?: boolean; allow?: boolean; version?: string | undefined } = {}) {
    const sent: Sent[] = [];
    const api = internalApi(
      testDeps({
        sessions: { current: async () => (options.session === false ? null : { did: ME, expiresAt: new Date() }) },
        authorizer: { may: async () => (options.allow === false ? "deny" : "allow") },
        report: async (...args: Sent) => (sent.push(args), { ok: true }),
        recordVersion: async () => ("version" in options ? options.version : "bafyreicid"),
      } as never),
    );
    return { sent, api };
  }
  const report = (body: unknown) =>
    new Request("http://backend/reports", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "s=1", origin: WEB_ORIGIN },
      body: JSON.stringify(body),
    });

  test("reports a public record as itself, at its current version", async () => {
    const { api, sent } = member();
    expect((await api.handle(report({ subject: CARD, reason: "harassment", details: " mean " }))).status).toBe(201);
    expect(sent).toEqual([[ME, { kind: "record", uri: CARD, cid: "bafyreicid" }, "harassment", "mean"]]);
  });

  test("reports a record with no public version as its account, naming it", async () => {
    const { api, sent } = member({ version: undefined });
    expect((await api.handle(report({ subject: CARD, reason: "spam" }))).status).toBe(201);
    expect(sent).toEqual([
      [ME, { kind: "account", did: OWNER }, "spam", `Reported item: ${CARD} (not public, or its PDS did not answer)`],
    ]);
  });

  test("refuses the caller's own account and records, no session, and a denied caller", async () => {
    const { api, sent } = member();
    expect((await api.handle(report({ subject: ME, reason: "spam" }))).status).toBe(400);
    expect(
      (await api.handle(report({ subject: `at://${ME}/sh.unset.card/3jzfcijpj2z2a`, reason: "spam" }))).status,
    ).toBe(400);
    expect((await member({ session: false }).api.handle(report({ subject: CARD, reason: "spam" }))).status).toBe(401);
    expect((await member({ allow: false }).api.handle(report({ subject: CARD, reason: "spam" }))).status).toBe(403);
    expect(sent).toEqual([]);
  });
});
