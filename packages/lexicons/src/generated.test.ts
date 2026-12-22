// What a consumer relies on in the generated code: each kind of schema can be used, and a record is only its own type.
import { describe, expect, test } from "bun:test";
import { com } from "./atproto.ts";
import authSpaces from "../lexicons/sh/unset/authSpaces.json";
import friends from "../lexicons/sh/unset/space/friends.json";
import { fromJson, sh, toJson } from "./index.ts";

const profile = sh.unset.actor.profile;
const LINK = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";

describe("a permission set", () => {
  test("holds every permission its schema asks for, in order", () => {
    const { nsid, permissions } = sh.unset.authSpaces.main;
    expect(nsid).toBe("sh.unset.authSpaces");
    expect(permissions.map(({ resource, options }) => ({ type: "permission", resource, ...options }))).toEqual(
      authSpaces.defs.main.permissions as never,
    );
  });
});

describe("a space", () => {
  test("names the collections its schema lists, and is addressed by its literal key", () => {
    const space = sh.unset.space.friends.main;
    expect(space.collections.map((collection) => collection.$type) as string[]).toEqual(friends.defs.main.collections);
    expect(String(space.spaceRefFor("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa"))).toEndWith("/sh.unset.space.friends/self");
    expect(space.isKey("other")).toBe(false);
  });
});

describe("a record", () => {
  const issues = (value: unknown) => {
    const result = profile.$safeParse(fromJson(value));
    return result.success ? [] : (result.reason as unknown as { issues: { path: unknown[] }[] }).issues;
  };

  test("of another type is refused for its type, and a broken one for its field", () => {
    expect(issues({ $type: "sh.unset.card", displayName: "Alice" })).toMatchObject([{ path: ["$type"] }]);
    expect(issues({ $type: profile.$nsid, displayName: 7 })).toMatchObject([{ path: ["displayName"] }]);
    expect(issues({ $type: profile.$nsid, displayName: "Alice" })).toEqual([]);
  });

  test("does not compile where another type is asked for", () => {
    const named = (record: sh.unset.actor.profile.Main) => record.displayName;
    const page: sh.unset.actor.page.Main = { $type: "sh.unset.actor.page", cards: [] };
    // @ts-expect-error A page is not a profile.
    expect(named(page)).toBeUndefined();
    // @ts-expect-error A profile's name is text.
    expect(profile.$safeParse(profile.$build({ displayName: 7 })).success).toBe(false);
  });
});

test("a value read into the data model goes on as the JSON it came as", () => {
  const json = {
    file: { $type: "blob", ref: { $link: LINK }, mimeType: "image/webp", size: 3 },
    link: { $link: LINK },
    bytes: { $bytes: "nFERjvLLiw9qm45JrqH9QTzyC2Lu1Xb4ne6+sBrCzI0" },
    other: [1, null, "text", { nested: true }],
  };
  expect(fromJson(json)).not.toEqual(json);
  expect(toJson(fromJson(json))).toEqual(json);
});

test("an upstream method is generated with its errors", () => {
  expect(com.atproto.repo.getRecord.main.errors).toContain("RecordNotFound");
  expect(com.atproto.repo.putRecord.main.errors).toContain("InvalidSwap");
});
