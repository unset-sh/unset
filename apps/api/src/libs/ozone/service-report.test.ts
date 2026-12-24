import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { REASON_TYPES } from "../../shared/reports/report.ts";
import { Secret } from "@unset-sh/server-kit";
import { loadServiceIdentity, type ServiceIdentity } from "../atproto/service-identity.ts";
import { ozoneAt } from "../atproto/ozone.fake.ts";
import { createServiceReports } from "./service-report.ts";

const MOD = "did:web:ozone.unset.test";
const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const identity: ServiceIdentity = {
  did: "did:web:unset.test",
  document: () => ({}) as never,
  signServiceJwt: async ({ aud, lxm }) => `signed:${aud}:${lxm}`,
};

function ozone(status = 200) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    return Response.json({}, { status });
  }) as never;
  return {
    asked,
    file: createServiceReports({
      origin: "http://ozone:3000",
      moderationDid: MOD,
      identity,
      fetch,
    }),
  };
}

describe("createServiceReports", () => {
  test("files a record with unset's service auth for Ozone's createReport", async () => {
    const { asked, file } = ozone();
    const subject = {
      kind: "record" as const,
      uri: `at://${OWNER}/sh.unset.card/3jzfcijpj2z2a`,
      cid: "bafyrei",
    };
    expect(
      await file({
        subject,
        reasonType: REASON_TYPES.spam,
        comment: "spam links",
        automated: false,
      }),
    ).toBe("filed");
    const { url, init } = asked[0] ?? { url: "", init: undefined };
    expect(url).toBe("http://ozone:3000/xrpc/com.atproto.moderation.createReport");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer signed:${MOD}:com.atproto.moderation.createReport`,
    );
    expect(JSON.parse(init?.body as string)).toEqual({
      reasonType: "com.atproto.moderation.defs#reasonSpam",
      subject: {
        $type: "com.atproto.repo.strongRef",
        uri: subject.uri,
        cid: "bafyrei",
      },
      reason: "spam links",
      modTool: { name: "unset" },
    });
  });

  test("marks an automatic check's report and names an account by repoRef", async () => {
    const { asked, file } = ozone();
    await file({
      subject: { kind: "account", did: OWNER },
      reasonType: REASON_TYPES.childSafetyCsam,
      automated: true,
    });
    expect(JSON.parse(asked[0]?.init?.body as string)).toEqual({
      reasonType: "tools.ozone.report.defs#reasonChildSafetyCSAM",
      subject: { $type: "com.atproto.admin.defs#repoRef", did: OWNER },
      modTool: { name: "unset", meta: { isAutomated: true } },
    });
  });

  test("marks a report that was sent before", async () => {
    const { asked, file } = ozone();
    const report = { subject: { kind: "account" as const, did: OWNER }, reasonType: REASON_TYPES.childSafetyCsam };
    await file({ ...report, automated: true, again: true });
    expect(JSON.parse(asked[0]?.init?.body as string)).toMatchObject({
      modTool: { name: "unset", meta: { isAutomated: true, sentAgain: true } },
    });
  });

  test("a refused report is refused; a failure, a limit or a refusal of unset itself is unavailable", async () => {
    const account = {
      subject: { kind: "account" as const, did: OWNER },
      reasonType: REASON_TYPES.other,
    };
    for (const status of [400, 403, 413])
      expect(await ozone(status).file({ ...account, automated: false })).toBe("refused");
    for (const status of [401, 429, 500, 502])
      expect(await ozone(status).file({ ...account, automated: false })).toBe("unavailable");
    const down = createServiceReports({
      origin: "http://ozone:3000",
      moderationDid: MOD,
      identity,
      fetch: () => Promise.reject(new Error("down")),
    });
    expect(await down({ ...account, automated: false })).toBe("unavailable");
  });

  test("unset's own document is one Ozone takes a report from", async () => {
    const own = await loadServiceIdentity("https://unset.test", new Secret("1f".repeat(32)));
    if (own === undefined) throw new Error("no identity");
    const document = own.document();
    const answered = async (published: object | undefined) => {
      const taker = ozoneAt({ did: MOD, documentOf: (did) => (did === own.did ? published : undefined) });
      const file = createServiceReports({
        origin: "http://ozone:3000",
        moderationDid: MOD,
        identity: own,
        fetch: taker.fetch,
      });
      const report = { subject: { kind: "account" as const, did: OWNER }, reasonType: REASON_TYPES.other };
      return [await file({ ...report, automated: true }), taker.reports.map(({ reportedBy }) => reportedBy)];
    };
    expect(await answered(document)).toEqual(["filed", ["did:web:unset.test"]]);
    expect(await answered({ ...document, alsoKnownAs: [] })).toEqual(["unavailable", []]);
    expect(await answered({ ...document, service: [] })).toEqual(["unavailable", []]);
    expect(await answered({ ...document, verificationMethod: [] })).toEqual(["unavailable", []]);
    expect(await answered(undefined)).toEqual(["unavailable", []]);
  });
});
