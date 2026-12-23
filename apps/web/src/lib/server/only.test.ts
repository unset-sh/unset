import { expect, test } from "vitest";
import { only } from "./only.ts";

test("only_the_named_fields_reach_the_browser_and_absent_ones_stay_absent", () => {
  const answer: { did: string; handle?: string; note: string } = { did: "did:plc:a", note: "for the server" };
  const shown = only(answer, "did", "handle");
  expect(shown).toStrictEqual({ did: "did:plc:a" });
  // @ts-expect-error a field the page did not name is not there to use
  expect(shown.note).toBeUndefined();
});
