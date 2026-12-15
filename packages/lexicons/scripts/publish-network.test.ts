import { expect, test } from "bun:test";
import { authorityDomain, groupByAuthority, schemaRecord, txtName } from "./publish-network.ts";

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
