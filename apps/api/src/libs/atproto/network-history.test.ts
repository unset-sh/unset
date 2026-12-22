// An account's public history against a fake AppView: the profile's age and counts, nothing for an unknown account or
// another DID's profile, and a failure for an AppView that cannot answer.
import { describe, expect, test } from "bun:test";
import type { Fetch } from "../egress/library-fetch.ts";
import { createNetworkHistory } from "./network-history.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function appview(answer: () => Response) {
  const asked: string[] = [];
  const fetch: Fetch = async (input) => {
    asked.push(input instanceof Request ? input.url : input.toString());
    return answer();
  };
  return { history: createNetworkHistory(fetch), asked };
}

describe("network history", () => {
  test("reads the profile's creation, posts and followers, asking only by DID", async () => {
    const { history, asked } = appview(() =>
      json({
        did: DID,
        handle: "a.test",
        createdAt: "2024-01-02T03:04:05.000Z",
        postsCount: 12,
        followersCount: 30,
      }),
    );
    expect(await history(DID)).toEqual({
      since: new Date("2024-01-02T03:04:05.000Z"),
      posts: 12,
      followers: 30,
    });
    expect(asked).toEqual([
      "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=did%3Aplc%3Aaaaaaaaaaaaaaaaaaaaaaaaa",
    ]);
  });

  test("an unknown account, another DID's profile or one with no creation date has no history", async () => {
    expect(await appview(() => json({ error: "InvalidRequest" }, 400)).history(DID)).toBeNull();
    expect(
      await appview(() => json({ did: "did:plc:other", createdAt: "2024-01-01T00:00:00Z" })).history(DID),
    ).toBeNull();
    expect(await appview(() => json({ did: DID, postsCount: 5 })).history(DID)).toBeNull();
  });

  test("counts that are missing or not numbers are zero", async () => {
    const { history } = appview(() => json({ did: DID, createdAt: "2024-01-01T00:00:00Z", postsCount: "many" }));
    expect(await history(DID)).toEqual({
      since: new Date("2024-01-01T00:00:00Z"),
      posts: 0,
      followers: 0,
    });
  });

  test("an AppView that fails is a failure, not an account with no history", async () => {
    await expect(appview(() => json({}, 502)).history(DID)).rejects.toThrow();
  });
});
