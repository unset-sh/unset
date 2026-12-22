// The generated lexicons as another workspace sees them: through the declarations in packages/lexicons/types. The
// directives below are the test: `tsc` fails on one that hides no error.
import { expect, test } from "bun:test";
import type { sh } from "@unset-sh/lexicons";
import { com } from "@unset-sh/lexicons/atproto";

const kindOf = (record: sh.unset.card.Main) => record.$type;

test("a record of another type, or a call without what its lexicon requires, does not compile", () => {
  const page = { $type: "sh.unset.actor.page", cards: [], createdAt: "2026-12-22T12:00:00.000Z" } as const;
  // @ts-expect-error A page is no card.
  expect<string>(kindOf(page)).toBe("sh.unset.actor.page");
  // @ts-expect-error getRecord needs its record key.
  const params: com.atproto.repo.getRecord.$Params = { repo: "did:plc:a", collection: "sh.unset.card" };
  expect(com.atproto.repo.getRecord.main.parameters.safeParse(params).success).toBe(false);
});
