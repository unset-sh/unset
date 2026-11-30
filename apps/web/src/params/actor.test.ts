// The `actor` param: handles and DIDs match, everything else is a 404 before any backend call.
import { expect, test } from "vitest";
import { actor } from "./actor.ts";

test("handles_and_dids_match", () => {
  for (const good of [
    "alice.example.com",
    "Alice.Example.COM",
    "a-b.example.co",
    "did:plc:abcdefghijklmnopqrstuvwx",
    "did:web:example.com",
    "did:web:example.com:3000",
  ]) {
    expect(actor(good), good).toBe(good);
  }
});

test("anything_else_does_not_match", () => {
  const bad = [
    "",
    "alice",
    "alice..example.com",
    "-alice.example.com",
    "alice.example.1com",
    "a b.example.com",
    "did:plc:short",
    "did:plc:ABCDEFGHIJKLMNOPQRSTUVWX",
    "did:plc:abcdefghijklmnopqrstuvwx/extra",
    "did:key:z6Mk",
    "did:web:",
    "../etc/passwd",
    `${"a".repeat(63)}.`.repeat(4) + "com",
    `did:web:${"a".repeat(260)}`,
  ];
  for (const input of bad) expect(actor(input), input).toBeUndefined();
});
