import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { addressKey, blockedAddress, EMPTY_LISTS, listsFrom, termHits } from "./lists.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("addressKey", () => {
  test("drops the scheme, the fragment and a bare root path, and lowercases the host", () => {
    expect(addressKey("https://Blocked.Example/Path?q=1#top")).toBe("blocked.example/Path?q=1");
    expect(addressKey("http://blocked.example/")).toBe("blocked.example");
    expect(addressKey("blocked.example/path")).toBe("blocked.example/path");
  });

  test("drops a trailing dot on the host", () => {
    expect(addressKey("https://Blocked.Example./path")).toBe("blocked.example/path");
    expect(addressKey("https://blocked.example.:8443/")).toBe("blocked.example:8443");
    expect(addressKey("https://blocked.example../path")).toBe("blocked.example/path");
  });

  test("a host with many dots inside takes no longer than another of its length", () => {
    const began = performance.now();
    expect(addressKey(`https://a${".".repeat(80_000)}b./path`)).toBe(`a${".".repeat(80_000)}b/path`);
    expect(performance.now() - began).toBeLessThan(500);
  });

  test("is undefined for anything but a web address", () => {
    expect(addressKey("mailto:a@example.com")).toBeUndefined();
    expect(addressKey("not an address")).toBeUndefined();
  });
});

describe("listsFrom", () => {
  test("reads addresses, address hashes and terms", () => {
    const lists = listsFrom({
      source: "test",
      urls: ["https://blocked.example/a"],
      urlSha256: [sha256("hashed.example/b")],
      terms: ["Unset Test Term"],
    });
    expect(lists).toBeDefined();
    expect(lists?.source).toBe("test");
    expect(lists?.size).toBe(3);
  });

  test("refuses a list out of shape, so a broken list is never taken as empty", () => {
    expect(listsFrom({ source: "test", urls: "https://blocked.example" })).toBeUndefined();
    expect(listsFrom({ source: "test", urlSha256: ["not-a-hash"] })).toBeUndefined();
    expect(listsFrom({ source: "test", urls: ["mailto:a@example.com"] })).toBeUndefined();
    expect(listsFrom({ source: "test", terms: [""] })).toBeUndefined();
    expect(listsFrom(null)).toBeUndefined();
  });
});

describe("blockedAddress", () => {
  const lists = listsFrom({
    source: "test",
    urls: ["blocked.example/a"],
    urlSha256: [sha256("hashed.example/b?x=1")],
  });
  if (lists === undefined) throw new Error("test list refused");

  test("matches an address exactly, in any scheme, case of host or fragment", () => {
    expect(blockedAddress(lists, ["https://BLOCKED.example/a#x"])).toBe(true);
    expect(blockedAddress(lists, ["http://hashed.example/b?x=1"])).toBe(true);
  });

  test("matches an address written without a scheme, and with or without www", () => {
    expect(blockedAddress(lists, ["Blocked.Example/a"])).toBe(true);
    expect(blockedAddress(lists, ["www.blocked.example/a"])).toBe(true);
    expect(blockedAddress(lists, ["https://WWW.hashed.example/b?x=1"])).toBe(true);
    const listedWithWww = listsFrom({ source: "test", urls: ["https://www.listed.example/c"] });
    if (listedWithWww === undefined) throw new Error("test list refused");
    expect(blockedAddress(listedWithWww, ["listed.example/c"])).toBe(true);
  });

  test("does not match a longer or shorter address", () => {
    expect(blockedAddress(lists, ["https://blocked.example/a/more", "https://blocked.example/"])).toBe(false);
    expect(blockedAddress(lists, ["https://hashed.example/b"])).toBe(false);
    expect(blockedAddress(EMPTY_LISTS, ["https://blocked.example/a"])).toBe(false);
  });
});

describe("termHits", () => {
  const lists = listsFrom({ source: "test", terms: ["unset test term", "ｓｈｏｕｔ"] });
  if (lists === undefined) throw new Error("test list refused");

  test("finds whole terms in any case or width", () => {
    expect(termHits(lists, ["An UNSET Test Term here", "shout!"])).toBe(2);
  });

  test("finds a term written with look-alike letters, invisible characters or accents", () => {
    const paypal = listsFrom({ source: "test", terms: ["paypal", "Οnе"] });
    if (paypal === undefined) throw new Error("test list refused");
    expect(termHits(paypal, ["p\u0430ypal"])).toBe(1);
    expect(termHits(paypal, ["P\u0410YP\u0391L"])).toBe(1);
    expect(termHits(paypal, ["pay\u200bpal", "pa\u00adypal", "páypal"])).toBe(1);
    expect(termHits(paypal, ["one"])).toBe(1);
    expect(termHits(paypal, ["p\u0430ypals", "pауpаl"])).toBe(1);
  });

  test("finds a term that an invisible character separates from the word before it", () => {
    const term = listsFrom({ source: "test", terms: ["term"] });
    if (term === undefined) throw new Error("test list refused");
    expect(termHits(term, ["good\u200bterm"])).toBe(1);
    expect(termHits(term, ["te\u200brm"])).toBe(1);
  });

  test("folds a Cyrillic or Greek word the same in either case", () => {
    const words = listsFrom({ source: "test", terms: ["\u043a\u043e\u0442", "\u039a\u0391\u0397"] });
    if (words === undefined) throw new Error("test list refused");
    expect(termHits(words, ["\u041a\u041e\u0422"])).toBe(1);
    expect(termHits(words, ["\u03ba\u03b1\u03b7"])).toBe(1);
    expect(termHits(words, ["kot", "KAH"])).toBe(2);
  });

  test("folds letters with a stroke or without a dot", () => {
    const words = listsFrom({ source: "test", terms: ["lodz", "oil"] });
    if (words === undefined) throw new Error("test list refused");
    expect(termHits(words, ["\u0141\u00f3\u0111\u017a", "\u00f8\u0131l"])).toBe(2);
  });

  test("keeps the marks of other scripts, so their words stay apart", () => {
    const thai = listsFrom({ source: "test", terms: ["\u0e17", "\u0e17\u0e01", "\u0915\u092f\u093e", "\u304b"] });
    if (thai === undefined) throw new Error("test list refused");
    expect(termHits(thai, ["\u0e17\u0e35\u0e48 \u0e17\u0e38\u0e01", "\u0915\u094d\u092f\u093e", "\u304c"])).toBe(0);
  });

  test("finds nothing in ordinary sentences of other scripts", () => {
    const listed = listsFrom({ source: "test", terms: ["cop", "pop", "tome"] });
    if (listed === undefined) throw new Error("test list refused");
    expect(
      termHits(listed, [
        "\u041a\u0430\u043a \u0434\u0435\u043b\u0430? \u0412\u0441\u0451 \u0445\u043e\u0440\u043e\u0448\u043e.",
      ]),
    ).toBe(0);
    expect(
      termHits(listed, [
        "\u039a\u03b1\u03bb\u03b7\u03bc\u03ad\u03c1\u03b1, \u03c4\u03af \u03ba\u03ac\u03bd\u03b5\u03b9\u03c2;",
      ]),
    ).toBe(0);
    expect(
      termHits(listed, [
        "\u0906\u092a \u0915\u0948\u0938\u0947 \u0939\u0948\u0902?",
        "\u0e2a\u0e27\u0e31\u0e2a\u0e14\u0e35\u0e04\u0e23\u0e31\u0e1a",
      ]),
    ).toBe(0);
  });

  test("does not find a term inside a longer word", () => {
    expect(termHits(lists, ["unset test terms", "shouted"])).toBe(0);
    expect(termHits(EMPTY_LISTS, ["unset test term"])).toBe(0);
  });
});
