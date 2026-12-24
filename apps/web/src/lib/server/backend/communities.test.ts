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
    const { sent, communities } = recording(() => Response.json({ data: [entry], cursor: "next", limited: true }));
    expect(await communities.communityActivity(TOKEN, "riders.c.unset.test", "c1", deadline())).toEqual({
      ok: true,
      entries: [entry],
      cursor: "next",
      limited: true,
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

describe("a community's avatar", () => {
  test("is read with its version, and a change names it; one made over an older version is a conflict", async () => {
    const actor = "riders.c.unset.test";
    const read = recording(() => Response.json({ cid: "about-1" }));
    expect(await read.communities.communityAvatar(TOKEN, actor, deadline())).toEqual({
      ok: true,
      avatar: null,
      cid: "about-1",
    });
    const { sent, communities } = recording(() =>
      Response.json({ type: "about:blank", title: "Conflict", status: 409, code: "conflict" }, { status: 409 }),
    );
    const conflict = { ok: false, code: "profile.conflict" };
    const draft = "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f";
    expect(await communities.setCommunityAvatar(TOKEN, actor, { draft, cid: "about-1" }, deadline())).toEqual(conflict);
    expect(await communities.setCommunityAvatar(TOKEN, actor, { draft: null, cid: "about-1" }, deadline())).toEqual(
      conflict,
    );
    expect(await sent[0]?.json()).toEqual({ draft, cid: "about-1" });
    expect([sent[1]?.method, new URL(sent[1]?.url ?? "").search]).toEqual(["DELETE", "?cid=about-1"]);
  });
});
