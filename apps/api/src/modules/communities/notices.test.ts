import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { ADMINS_ASKED, createCommunityNotices, type CommunityNotice } from "./notices.ts";

const GROUP = "did:plc:group" as Did;
const FOUNDER = "did:plc:founder" as Did;
const DEMOTED = "did:plc:demoted" as Did;
const ASKER = "did:plc:asker" as Did;

function harness(options: { holders?: Did[]; admitting?: Did[]; failing?: Did[] } = {}) {
  const told: { to: Did; reason: CommunityNotice; topic: string | undefined }[] = [];
  const forgot: [Did, Did][] = [];
  const notices = createCommunityNotices({
    holders: async (_group, limit, after) =>
      [...(options.holders ?? [FOUNDER, DEMOTED])]
        .sort()
        .filter((member) => after === undefined || member > after)
        .slice(0, limit),
    admits: async (member) => {
      if (options.failing?.includes(member)) throw new Error("host down");
      return (options.admitting ?? [FOUNDER]).includes(member);
    },
    tell: async (to, reason, _group, topic) => {
      told.push({ to, reason, topic });
    },
    forget: async (member, group) => {
      forgot.push([member, group]);
    },
  });
  return { notices, told, forgot };
}

describe("community notices", () => {
  test("a request waiting tells only the grant holders the host still lets admit", async () => {
    const { notices, told } = harness();
    await notices.requested(GROUP, "riders.c.unset.test", ASKER);
    expect(told).toEqual([
      {
        to: FOUNDER,
        reason: "community_join_request",
        topic: "riders.c.unset.test",
      },
    ]);
  });

  test("admins past the first page of grant holders are still told, up to the most asked", async () => {
    const members = Array.from({ length: 60 }, (_, n) => `did:plc:m${String(n).padStart(3, "0")}` as Did);
    const late = members.slice(-(ADMINS_ASKED + 2));
    const { notices, told } = harness({ holders: members, admitting: late });
    await notices.requested(GROUP, "riders.c.unset.test", ASKER);
    expect(told.map((each) => each.to)).toEqual(late.slice(0, ADMINS_ASKED));
  });

  test("the one asking is never told of their own request", async () => {
    const { notices, told } = harness({ holders: [ASKER], admitting: [ASKER] });
    await notices.requested(GROUP, "riders.c.unset.test", ASKER);
    expect(told).toEqual([]);
  });

  test("a host that cannot answer for one holder still lets the others be told", async () => {
    const { notices, told } = harness({
      failing: [DEMOTED],
      admitting: [FOUNDER, DEMOTED],
    });
    await notices.requested(GROUP, "riders.c.unset.test", ASKER);
    expect(told.map((each) => each.to)).toEqual([FOUNDER]);
  });

  test("the member let in is told, by the community's handle", async () => {
    const { notices, told } = harness();
    await notices.admitted(GROUP, "riders.c.unset.test", ASKER);
    expect(told).toEqual([{ to: ASKER, reason: "community_accepted", topic: "riders.c.unset.test" }]);
  });

  test("a handle too long for a topic is left out", async () => {
    const { notices, told } = harness();
    await notices.admitted(GROUP, `${"a".repeat(60)}.c.unset.test`, ASKER);
    expect(told[0]?.topic).toBeUndefined();
  });

  test("leaving forgets the member's choices for that community", async () => {
    const { notices, forgot } = harness();
    await notices.left(GROUP, ASKER);
    expect(forgot).toEqual([[ASKER, GROUP]]);
  });
});
