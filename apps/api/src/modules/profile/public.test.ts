// GET /users/:actor/profile is public. The resolver's handle string is returned as-is, including handle.invalid.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../../server/internal-api.ts";
import { testDeps } from "../../server/test-deps.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

const get = (actor: string, read: (actor: string) => Promise<unknown>) =>
  internalApi(
    testDeps({
      publicProfiles: {
        read: read as never,
      },
    }),
  ).handle(new Request(`http://backend/users/${actor}/profile`));

describe("GET /users/:actor/profile", () => {
  test("returns the resolver profile with no session", async () => {
    const response = await get(DID, async () => ({
      ok: true,
      profile: { did: DID, handle: "handle.invalid", displayName: "Ada" },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ did: DID, handle: "handle.invalid", displayName: "Ada" });
  });

  test("an unknown actor and a missing record are the same not_found", async () => {
    const response = await get("nope.example", async () => ({ ok: false, reason: "not_found" }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
    });
  });

  test("a lookup that cannot finish is 503 and not a missing profile", async () => {
    const response = await get(DID, async () => ({ ok: false, reason: "unavailable" }));
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe("pds_unreachable");
  });

  test("an actor longer than a DID can be is refused before any lookup", async () => {
    let reads = 0;
    const response = await get("a".repeat(2049), async () => {
      reads += 1;
      return { ok: false, reason: "not_found" };
    });
    expect(response.status).toBe(422);
    expect(reads).toBe(0);
  });
});
