// What the server relies on: the generated sh.unset.actor.profile validator, fed a record as the PDS returns it (JSON).
import { expect, test } from "bun:test";
import { fromJson, sh } from "./index.ts";

const profile = sh.unset.actor.profile;
const CID = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";

test("a JSON record with a blob avatar is valid once read as lexicon data", () => {
  const avatar = { $type: "blob", ref: { $link: CID }, mimeType: "image/png", size: 10 };
  const record = { $type: profile.$nsid, displayName: "Alice", avatar };
  expect(profile.$safeParse(fromJson(record)).success).toBe(true);
  expect(profile.$safeParse(record).success).toBe(false);
});

test("a field the lexicon does not define is kept, as the specification asks", () => {
  const result = profile.$safeParse({ $type: profile.$nsid, pronouns: "they/them" });
  expect(result).toMatchObject({ success: true, value: { pronouns: "they/them" } });
});

test("limits count graphemes and UTF-8 bytes", () => {
  const name = (displayName: string) => profile.$safeParse({ $type: profile.$nsid, displayName }).success;
  expect(name("a".repeat(64))).toBe(true);
  expect(name("a".repeat(65))).toBe(false);
  expect(name("👨‍👩‍👧".repeat(40))).toBe(false);
});
