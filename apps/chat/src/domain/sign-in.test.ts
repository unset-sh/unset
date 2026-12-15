import { expect, test } from "bun:test";
import { messageTarget, renewDelayMs, setupReturn, takeTicket, wantsStep } from "./sign-in.ts";

test("the ticket leaves the address bar whatever it holds", () => {
  const kept: string[] = [];
  const tab = (hash: string) => ({
    location: { pathname: "/", search: "?dock", hash },
    history: { replaceState: (_d: unknown, _u: string, url: string) => void kept.push(url) },
  });
  expect(takeTicket(tab("#ticket=abc"))).toEqual({ ticket: "abc", reset: null, forceReset: null });
  expect(takeTicket(tab("#ticket=a&ticket=b")).ticket).toBeNull();
  expect(takeTicket(tab("")).ticket).toBeNull();
  expect(takeTicket(tab("#ticket=a&reset=b"))).toEqual({ ticket: "a", reset: "b", forceReset: null });
  expect(takeTicket(tab("#ticket=a&force-reset=b")).forceReset).toBe("b");
  expect(takeTicket(tab("#ticket=a&reset=b&reset=c")).reset).toBeNull();
  expect(kept).toHaveLength(6);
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

test("Back to unset only for /setup with one return path on unset.sh", () => {
  const web = "https://unset.sh";
  const at = (pathname: string, search: string) => setupReturn({ pathname, search }, web);
  expect(at("/setup", "?return=%2Fhome%3Fstep%3D2")).toBe("https://unset.sh/home?step=2");
  expect(at("/setup", "?return=/")).toBe("https://unset.sh/");
  // The shell's unset.dock.setup tab (web's setupHref): its own path and query, encoded.
  expect(at("/setup", "?return=%2F%40alice.test%3Ftab%3Dcards")).toBe("https://unset.sh/@alice.test?tab=cards");
  for (const bad of ["?return=//evil.example", "?return=/%5Cevil", "?return=https://evil.example", "?return=home"])
    expect(at("/setup", bad)).toBeNull();
  expect(at("/setup", "?return=/a&return=/b")).toBeNull();
  expect(at("/setup", "")).toBeNull();
  expect(at("/", "?return=/home")).toBeNull();
  expect(setupReturn({ pathname: "/setup", search: "?return=/home" }, null)).toBeNull();
});

test("a new key is asked for only by /setup?step=new-key", () => {
  expect(wantsStep({ pathname: "/setup", search: "?step=new-key&return=/settings/security" }, "new-key")).toBe(true);
  expect(wantsStep({ pathname: "/", search: "?step=new-key" }, "new-key")).toBe(false);
  expect(wantsStep({ pathname: "/setup", search: "?step=other" }, "new-key")).toBe(false);
  expect(wantsStep({ pathname: "/setup", search: "?step=new-key&step=new-key" }, "new-key")).toBe(false);
  expect(wantsStep({ pathname: "/setup", search: "?step=old-key" }, "old-key")).toBe(true);
  expect(wantsStep({ pathname: "/setup", search: "?step=new-key" }, "old-key")).toBe(false);
});
