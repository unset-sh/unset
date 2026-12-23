import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import type { GroupGrantStores } from "../../postgres/group-grants.ts";
import type { SavedSession } from "../oauth/oauth-client.ts";
import { createGroupGrantRevocation } from "./revoke.ts";

const MEMBER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const ERASURE = "2026-12-22 12:00:00.123456+00";
type Grants = Pick<GroupGrantStores<SavedSession>, "toEnd">;

describe("ending a member's community grants", () => {
  test("revokes each through a client over that member's own grants", async () => {
    const revoked: string[] = [];
    const asked: string[][] = [];
    const store = { get: async () => undefined, set: async () => undefined, del: async () => undefined };
    const grants: Grants = {
      toEnd: async (...which) => {
        asked.push(which);
        return { groups: ["did:plc:gggggggggggggggggggggggg", "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"], store };
      },
    };
    const end = createGroupGrantRevocation({
      grants,
      clientFor: (over) => ({
        revoke: async (group: string) => void revoked.push(over === store ? group : "another store"),
      }),
    });
    await end(MEMBER, ERASURE, new AbortController().signal);
    expect(asked).toEqual([[MEMBER, ERASURE]]);
    expect(revoked).toEqual(["did:plc:gggggggggggggggggggggggg", "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"]);
  });

  test("stops before the next host once the deadline has passed", async () => {
    const revoked: string[] = [];
    const deadline = new AbortController();
    const store = { get: async () => undefined, set: async () => undefined, del: async () => undefined };
    const grants: Grants = {
      toEnd: async () => ({ groups: ["did:plc:gggggggggggggggggggggggg", "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"], store }),
    };
    const end = createGroupGrantRevocation({
      grants,
      clientFor: () => ({
        revoke: async (group: string) => {
          revoked.push(group);
          deadline.abort();
        },
      }),
    });
    await expect(end(MEMBER, ERASURE, deadline.signal)).rejects.toThrow();
    expect(revoked).toEqual(["did:plc:gggggggggggggggggggggggg"]);
  });

  test("a member with none asks no host", async () => {
    const store = { get: async () => undefined, set: async () => undefined, del: async () => undefined };
    const grants: Grants = { toEnd: async () => ({ groups: [], store }) };
    const end = createGroupGrantRevocation({
      grants,
      clientFor: () => {
        throw new Error("no client needed");
      },
    });
    await end(MEMBER, ERASURE, new AbortController().signal);
  });
});
