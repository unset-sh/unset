import { describe, expect, test } from "bun:test";
import type { Authorizer, Decision } from "../authz/index.ts";
import type { Did } from "../identity/index.ts";
import { type CommunityHost, createCommunities, type Member } from "./community.ts";
import type { Role } from "./roles.ts";

const community = "did:plc:community" as Did;
const owner = "did:plc:owner" as Did;
const mod = "did:plc:mod" as Did;
const plain = "did:plc:plain" as Did;
const outsider = "did:plc:outsider" as Did;

function setup(decision: Decision = "allow", list: Member[] | null = []) {
  let members = list;
  const facts: string[] = [];
  const host: CommunityHost = {
    found: async ({ handle }) =>
      handle.startsWith("taken.") ? { ok: false, reason: "handle_taken" } : { ok: true, did: community },
    members: async () => members,
    setMember: async (_, did, role) => {
      members = (members ?? []).filter((member) => member.did !== did);
      if (role !== null) members.push({ did, role });
      return true;
    },
  };
  const authorizer: Authorizer = { may: async () => decision, ready: async () => true };
  const communities = createCommunities({
    host,
    authorizer,
    facts: {
      recordRole: async (_, did, role) => void facts.push(`${did} ${role}`),
      forgetRole: async (_, did) => void facts.push(`${did} -`),
    },
    serialise: (_, fn) => fn(),
    handleDomain: ".staging.unset.name",
  });
  return { communities, facts, members: () => members };
}

const seeded: Member[] = [
  { did: owner, role: "owner" },
  { did: mod, role: "moderator" },
  { did: plain, role: "member" },
];

describe("found", () => {
  test("the founder owns the new community, in OpenFGA too", async () => {
    const { communities, facts } = setup();
    expect(await communities.found(owner, { name: " Hikers ", label: "hikers" })).toEqual({
      ok: true,
      did: community,
      handle: "hikers.staging.unset.name",
    });
    expect(facts).toEqual([`${owner} owner`]);
  });

  test("a bad name or handle, or a taken one, is refused", async () => {
    const { communities } = setup();
    expect(await communities.found(owner, { name: " ", label: "hikers" })).toEqual({ ok: false, code: "name_invalid" });
    expect(await communities.found(owner, { name: "x", label: "Hi" })).toEqual({ ok: false, code: "handle_invalid" });
    expect(await communities.found(owner, { name: "x", label: "taken" })).toEqual({ ok: false, code: "handle_taken" });
  });
});

describe("members", () => {
  test("refused when the copy says no or cannot answer", async () => {
    expect((await setup("deny", seeded).communities.members(outsider, community)).ok).toBe(false);
    expect(await setup("unavailable", seeded).communities.members(owner, community)).toEqual({
      ok: false,
      code: "unavailable",
    });
  });

  test("the list wins when the copy is stale", async () => {
    expect(await setup("allow", seeded).communities.members(outsider, community)).toEqual({
      ok: false,
      code: "forbidden",
    });
  });
});

describe("change", () => {
  test("a moderator removes a member, and the copy follows", async () => {
    const { communities, facts, members } = setup("allow", [...seeded]);
    expect(await communities.change(mod, community, plain, null)).toEqual({ ok: true });
    expect(members()?.map((member) => member.did)).toEqual([owner, mod]);
    expect(facts).toEqual([`${plain} -`]);
  });

  test("a refused change writes nothing", async () => {
    const { communities, facts } = setup("allow", [...seeded]);
    expect(await communities.change(plain, community, mod, null)).toEqual({ ok: false, code: "not_allowed" });
    expect(facts).toEqual([]);
  });

  test("the owner makes an admin", async () => {
    const { communities, facts } = setup("allow", [...seeded]);
    expect(await communities.change(owner, community, plain, "admin" as Role)).toEqual({ ok: true });
    expect(facts).toEqual([`${plain} admin`]);
  });

  test("an unreadable list is unavailable, not a guess", async () => {
    const { communities } = setup("allow", null);
    expect(await communities.change(owner, community, plain, null)).toEqual({ ok: false, code: "unavailable" });
  });
});
