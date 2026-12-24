import { describe, expect, test } from "bun:test";
import { parseTarget } from "./targets.ts";

const DID = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
const OTHER = "did:plc:cccccccccccccccccccccccc";
const PAGE = "sh.unset.actor.page";
const CARD = "sh.unset.card";
const TID = "3lzy2ji4nxx2k";
const space = (type: string, collection: string, rkey: string, { key = "self", author = DID } = {}) =>
  `at:space/${DID}/${type}/${key}/${author}/${collection}/${rkey}`;

describe("a bookmark may name", () => {
  test.each([
    [`at://${DID}/${PAGE}/self`, { kind: "page", did: DID, rkey: "self" }],
    [`at://${DID}/${CARD}/${TID}`, { kind: "card", did: DID, rkey: TID }],
    [`at://${DID}/app.bsky.feed.post/${TID}`, { kind: "record", did: DID, rkey: TID }],
    [space("sh.unset.space.friends", PAGE, "self"), { kind: "protected_page", did: DID, rkey: "self" }],
    [space("sh.unset.space.followers", CARD, TID), { kind: "protected_card", did: DID, rkey: TID }],
    [space("sh.unset.space.chosen", CARD, TID), { kind: "protected_card", did: DID, rkey: TID }],
    ["https://example.com/a?b=c#d", { kind: "link" }],
    ["http://example.com", { kind: "link" }],
  ])("%s", (uri, expected) => {
    expect(parseTarget(uri)).toEqual({ uri, ...expected } as never);
  });
});

describe("a bookmark may not name", () => {
  test.each([
    ["a handle", `at://alice.example.com/${PAGE}/self`],
    ["a whole repository", `at://${DID}`],
    ["a collection", `at://${DID}/${CARD}`],
    ["a record key that is a path", `at://${DID}/${CARD}/..`],
    ["more than a record", `at://${DID}/${CARD}/a/b`],
    ["a query on a record", `at://${DID}/${CARD}/a?b`],
    ["a space", `at:space/${DID}/sh.unset.space.friends/self`],
    ["a record in a private space", space("sh.unset.space.private", CARD, TID)],
    ["a request in an inbox", space("sh.unset.space.inbox", "sh.unset.graph.followRequest", "self")],
    ["another record in a protected space", space("sh.unset.space.friends", "sh.unset.fence", TID)],
    ["a card of one member in the space of another", space("sh.unset.space.friends", CARD, TID, { author: OTHER })],
    ["a space under another key", space("sh.unset.space.friends", CARD, TID, { key: TID })],
    ["a script", "javascript:alert(1)"],
    ["data", "data:text/html,hello"],
    ["a file", "file:///etc/hosts"],
    ["a link that is no website", "ftp://example.com/a"],
    ["a link with a user name", "https://alice@example.com/"],
    ["a link with a password", "https://:secret@example.com/"],
    ["a link without a host", "https://"],
    ["a link with one slash", "https:/example.com"],
    ["a link with a space", "https://example.com/a b"],
    ["a link with a line break", "https://example.com/\nb"],
    ["an address past the limit", `https://example.com/${"a".repeat(2048)}`],
    ["nothing", ""],
  ])("%s", (_what, uri) => {
    expect(parseTarget(uri)).toBeNull();
  });
});
