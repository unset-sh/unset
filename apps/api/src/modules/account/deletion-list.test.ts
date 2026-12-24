// The account page's list of what deletion removes and what stays, held to what the erasure removes
// (modules/account/erasure.ts) and to the data export's sections (modules/account/held.ts).
import { expect, test } from "bun:test";
import type { ErasureStep } from "./erasure.ts";
import { HELD } from "./held.ts";
import { DELETION_LIST } from "./contracts.ts";

type Listed = keyof typeof DELETION_LIST.deleted;

const ERASED_BY = {
  start: [],
  chat: ["chat", "chatServer"],
  groups: ["communities"],
  plugins: ["plugins"],
  rows: [
    "account",
    "signIns",
    "passkeys",
    "agentConsents",
    "notifications",
    "notificationEvents",
    "notificationSettings",
    "searchAndAi",
    "newMemberLimits",
    "removals",
  ],
  grant: ["grant"],
  facts: [],
} as const satisfies Record<ErasureStep, readonly Listed[]>;

test("the deletion list matches what deletion removes", () => {
  const sections = Object.entries(HELD);
  const removed = sections.filter(([, held]) => held.source !== "your PDS").map(([key]) => key);
  const onPds = sections.filter(([, held]) => held.source === "your PDS").map(([key]) => key);
  const deleted = Object.keys(DELETION_LIST.deleted);
  const kept = Object.keys(DELETION_LIST.kept);
  expect(deleted.filter((key) => key in HELD).sort()).toEqual(removed.sort());
  expect(kept.filter((key) => key in HELD).sort()).toEqual(onPds.sort());
  expect(new Set<string>(Object.values(ERASED_BY).flat())).toEqual(new Set(deleted));
  expect(kept).toContain("pdsAccount");
});
