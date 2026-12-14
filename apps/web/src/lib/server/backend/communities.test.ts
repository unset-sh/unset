// A community's members-only reads: the activity page carries its cursor both ways and a refusal is mapped.
import { describe, expect, test } from "vitest";
import { createBackendClient } from "./client.ts";
import { createCommunities } from "./communities.ts";

function recording(answer: () => Response) {
  const sent: Request[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return answer();
  }) as typeof fetch;
  return { sent, communities: createCommunities(createBackendClient({ url: "http://backend", fetcher })) };
}

const deadline = () => AbortSignal.timeout(1_000);
const TOKEN = "s".repeat(32);
const entry = { kind: "joined", did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", at: "2026-12-01T00:00:00.000Z" };

describe("a community's activity", () => {
  test("asks at the cursor given, as the member, and hands back the next one", async () => {
    const { sent, communities } = recording(() => Response.json({ data: [entry], cursor: "next" }));
    expect(await communities.communityActivity(TOKEN, "riders.c.unset.test", "c1", deadline())).toEqual({
      ok: true,
      entries: [entry],
      cursor: "next",
    });
    const url = new URL(sent[0]?.url ?? "");
    expect(url.pathname).toBe("/communities/riders.c.unset.test/activity");
    expect(url.searchParams.get("cursor")).toBe("c1");
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("the last page has no cursor, and a member the host refuses is told so", async () => {
    const last = recording(() => Response.json({ data: [] }));
    expect(await last.communities.communityActivity(TOKEN, "riders.c.unset.test", undefined, deadline())).toEqual({
      ok: true,
      entries: [],
    });
    expect(new URL(last.sent[0]?.url ?? "").searchParams.has("cursor")).toBe(false);
    const refused = recording(() =>
      Response.json(
        { type: "about:blank", title: "Forbidden", status: 403, code: "forbidden" },
        { status: 403, headers: { "content-type": "application/problem+json" } },
      ),
    );
    expect(
      await refused.communities.communityActivity(TOKEN, "riders.c.unset.test", undefined, deadline()),
    ).toMatchObject({
      ok: false,
    });
  });
});
