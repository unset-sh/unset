// The route params: `actor` matches handles and DIDs, `legal` the legal documents; anything else is a 404.
import { expect, test } from "vitest";
import { params } from "./params.ts";

const match = (name: keyof typeof params, input: string): unknown => {
  const result = params[name]["~standard"].validate(input);
  if (result instanceof Promise) throw new Error("matcher is synchronous");
  return result.issues ? undefined : result.value;
};

test("handles_and_dids_match", () => {
  for (const good of [
    "alice.example.com",
    "Alice.Example.COM",
    "a-b.example.co",
    "did:plc:abcdefghijklmnopqrstuvwx",
    "did:web:example.com",
    "did:web:example.com:3000",
  ]) {
    expect(match("actor", good), good).toBe(good);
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
  for (const input of bad) expect(match("actor", input), input).toBeUndefined();
});

test("legal_documents_match", () => {
  for (const good of ["terms", "privacy", "domains"]) expect(match("legal", good), good).toBe(good);
  for (const bad of ["", "Terms", "terms/", "cookies", "../terms"]) expect(match("legal", bad), bad).toBeUndefined();
});
