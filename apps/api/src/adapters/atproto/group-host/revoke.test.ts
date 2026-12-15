import { describe, expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import type { GroupGrantStores } from "../../postgres/group-grants.ts";
import type { SavedSession } from "../oauth/oauth-client.ts";
import { createGroupGrantRevocation } from "./revoke.ts";

const MEMBER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

describe("ending a member's community grants", () => {
  test("revokes each through a client over that member's own grants", async () => {
    const revoked: string[] = [];
    const stores: string[] = [];
    const grants = {
      groupsOf: async () => ["did:plc:gggggggggggggggggggggggg", "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"],
      forMember: (member: string) => {
        stores.push(member);
        return { get: async () => undefined, set: async () => undefined, del: async () => undefined };
      },
      newest: async () => [],
      holdersOf: async () => [],
    } as GroupGrantStores<SavedSession>;
    const end = createGroupGrantRevocation({
      grants,
      clientFor: () => ({ revoke: async (group: string) => void revoked.push(group) }),
    });
    await end(MEMBER, new AbortController().signal);
    expect(stores).toEqual([MEMBER]);
    expect(revoked).toEqual(["did:plc:gggggggggggggggggggggggg", "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"]);
  });

  test("stops before the next host once the deadline has passed", async () => {
    const revoked: string[] = [];
    const deadline = new AbortController();
    const grants = {
      groupsOf: async () => ["did:plc:gggggggggggggggggggggggg", "did:plc:hhhhhhhhhhhhhhhhhhhhhhhh"],
      forMember: () => ({ get: async () => undefined, set: async () => undefined, del: async () => undefined }),
    } as unknown as GroupGrantStores<SavedSession>;
    const end = createGroupGrantRevocation({
      grants,
      clientFor: () => ({
        revoke: async (group: string) => {
          revoked.push(group);
          deadline.abort();
        },
      }),
    });
    await expect(end(MEMBER, deadline.signal)).rejects.toThrow();
    expect(revoked).toEqual(["did:plc:gggggggggggggggggggggggg"]);
  });

  test("a member with none asks no host", async () => {
    const grants = {
      groupsOf: async () => [],
      forMember: () => {
        throw new Error("no store needed");
      },
    } as unknown as GroupGrantStores<SavedSession>;
    const end = createGroupGrantRevocation({
      grants,
      clientFor: () => {
        throw new Error("no client needed");
      },
    });
    await end(MEMBER, new AbortController().signal);
  });
});
