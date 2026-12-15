import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  authorityDomain,
  didArgument,
  groupByAuthority,
  plan,
  readDocuments,
  schemaRecord,
  txtName,
} from "./publish-network.ts";

test("authority is the NSID without its name, reversed", () => {
  expect(authorityDomain("sh.unset.actor.profile")).toBe("actor.unset.sh");
  expect(txtName("sh.unset.actor.profile")).toBe("_lexicon.actor.unset.sh");
  expect(txtName("sh.unset.authProfile")).toBe("_lexicon.unset.sh");
});

test("NSIDs share one TXT name per authority", () => {
  const groups = groupByAuthority(["sh.unset.plugin.notify", "sh.unset.actor.profile", "sh.unset.plugin.manifest"]);
  expect([...groups]).toEqual([
    ["_lexicon.actor.unset.sh", ["sh.unset.actor.profile"]],
    ["_lexicon.plugin.unset.sh", ["sh.unset.plugin.manifest", "sh.unset.plugin.notify"]],
  ]);
});

test("the record is the document with the schema type, keyed by NSID", () => {
  expect(schemaRecord({ id: "sh.unset.a.b", lexicon: 1 })).toEqual({
    rkey: "sh.unset.a.b",
    record: { $type: "com.atproto.lexicon.schema", id: "sh.unset.a.b", lexicon: 1 },
  });
});

test("only --did with a DID is accepted", () => {
  expect(didArgument(["--did", "did:plc:abc"])).toBe("did:plc:abc");
  expect(didArgument([])).toBeNull();
  expect(didArgument(["--did"])).toBeNull();
  expect(didArgument(["--did", "alice.test"])).toBeNull();
  expect(didArgument(["--did", "did:plc:abc", "extra"])).toBeNull();
});

test("the plan lists each TXT name once, then every record", () => {
  const output = plan("did:plc:abc", [
    { id: "sh.unset.actor.profile", lexicon: 1 },
    { id: "sh.unset.actor.page", lexicon: 1 },
  ]);
  expect(output.match(/_lexicon\.actor\.unset\.sh {2}TXT {2}"did=did:plc:abc" {2}\(2 lexicons\)/g)).toHaveLength(1);
  expect(output).toContain("at://did:plc:abc/com.atproto.lexicon.schema/sh.unset.actor.profile");
  expect(output).toContain("at://did:plc:abc/com.atproto.lexicon.schema/sh.unset.actor.page");
});

test("every sh.unset document is read, sorted by NSID", () => {
  const ids = readDocuments(join(import.meta.dirname, "..", "lexicons", "sh", "unset")).map((document) => document.id);
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.every((id) => id.startsWith("sh.unset."))).toBe(true);
  expect(ids).toEqual(ids.toSorted());
});
