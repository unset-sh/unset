// handle.ts answers as the official check does, and typed text and an address's segment differ only as they should.
import { isValidHandle } from "@atproto/syntax";
import fc from "fast-check";
import { expect, test } from "vitest";
import { params } from "../params.ts";
import { isHandle } from "./handle.ts";
import { typedHandle } from "./server/sign-in/handle.ts";

const label = (length: number) => "a".repeat(length);
const ACCEPTED = [
  "alice.example.com",
  "Alice.Example.COM",
  "4chan.org",
  "a.b1",
  `${label(63)}.com`,
  `${`${label(62)}.`.repeat(4)}a`,
  // Endings no account may register are still handles by their syntax; whether one exists is the resolver's to say.
  "alice.local",
  "alice.test",
  "handle.invalid",
];
const REFUSED = [
  "",
  "alice",
  ".alice.com",
  "alice.com.",
  "alice..com",
  "-a.com",
  "a-.com",
  "a.1com",
  "a_b.com",
  "a b.com",
  "a.com\n",
  "alicé.com",
  // The Kelvin sign, which lowercases to an ASCII k.
  "\u212Aate.com",
  `${label(64)}.com`,
  `${`${label(62)}.`.repeat(4)}ab`,
];

test("the syntax takes and refuses what the official check does", () => {
  for (const text of ACCEPTED) expect({ text, takes: isHandle(text) }).toEqual({ text, takes: true });
  for (const text of REFUSED) expect({ text, takes: isHandle(text) }).toEqual({ text, takes: false });
  const near = fc.string({ unit: fc.constantFrom(..."aZ9-._@\u212A\u0130"), maxLength: 12 });
  fc.assert(fc.property(fc.oneof(near, fc.domain()), (text) => isHandle(text) === isValidHandle(text)));
});

test("only typed text loses a leading @ and its capitals", async () => {
  const segment = async (text: string) => (await params.actor["~standard"].validate(text)).issues === undefined;
  expect(typedHandle("@Alice.Example.com")).toBe("alice.example.com");
  expect(typedHandle("@@alice.example.com")).toBeNull();
  expect(await segment("@alice.example.com")).toBe(false);
  expect(await segment("Alice.Example.com")).toBe(true);
  // The Kelvin sign lowercases to an ASCII k: taken, it would sign in as another handle than the one typed.
  expect(typedHandle("\u212Aate.example.com")).toBeNull();
  expect(await segment("\u212Aate.example.com")).toBe(false);
  expect(typedHandle("alice.local")).toBe("alice.local");
});
