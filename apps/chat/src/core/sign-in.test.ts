import { expect, test } from "bun:test";
import { messageTarget, renewDelayMs, takeTicket } from "./sign-in.ts";

test("the ticket leaves the address bar whatever it holds", () => {
  const kept: string[] = [];
  const tab = (hash: string) => ({
    location: { pathname: "/", search: "?dock", hash },
    history: { replaceState: (_d: unknown, _u: string, url: string) => void kept.push(url) },
  });
  expect(takeTicket(tab("#ticket=abc"))).toBe("abc");
  expect(takeTicket(tab("#ticket=a&ticket=b"))).toBeNull();
  expect(takeTicket(tab(""))).toBeNull();
  expect(kept).toEqual(["/?dock", "/?dock", "/?dock"]);
});

test("a Message link names one DID, as /dm/<did> or ?with=<did>", () => {
  expect(messageTarget("/dm/did:plc:abc")).toBe("did:plc:abc");
  expect(messageTarget("/dm/did%3Aplc%3Aabc")).toBe("did:plc:abc");
  expect(messageTarget("/?with=did:web:example.com")).toBe("did:web:example.com");
  expect(messageTarget("/?with=did:plc:a&with=did:plc:b")).toBeNull();
  expect(messageTarget("/?with=@someone:unset.cc")).toBeNull();
  expect(messageTarget("/")).toBeNull();
});

test("renewal comes a minute before the token ends, never below zero", () => {
  expect(renewDelayMs(120_000, 0)).toBe(60_000);
  expect(renewDelayMs(10_000, 0)).toBe(0);
});
