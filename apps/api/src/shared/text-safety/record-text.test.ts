import { describe, expect, test } from "bun:test";
import { recordText } from "./record-text.ts";

describe("recordText", () => {
  test("collects every string as words, and web addresses on their own or inside the words", () => {
    const record = {
      $type: "sh.unset.card",
      createdAt: "2026-12-10T00:00:00.000Z",
      content: {
        $type: "sh.unset.card.links",
        title: "My links",
        items: [{ uri: "https://example.com/a", label: "A" }],
      },
      text: "See [this](https://example.org/b?c=1), or http://example.net/d.",
    };
    expect(recordText(record)).toEqual({
      words: ["My links", "A", "See [this](https://example.org/b?c=1), or http://example.net/d."],
      urls: ["https://example.com/a", "https://example.org/b?c=1", "http://example.net/d"],
    });
  });

  test("skips types, record links, blob links, CIDs and dates", () => {
    const record = {
      $type: "sh.unset.card",
      cover: { image: { uri: "at://did:plc:abc/sh.unset.embed.image/1", cid: "bafyrei" }, alt: "A dog" },
      file: { $type: "blob", ref: { $link: "bafkrei" }, mimeType: "image/webp" },
      publishedAt: "2026-12-10T00:00:00.000Z",
    };
    expect(recordText(record)).toEqual({ words: ["A dog"], urls: [] });
  });

  test("finds addresses written without a scheme, but not mail addresses or the host inside a full address", () => {
    const record = {
      text: "Go to Blocked.Unset.test/known-abuse, www.example.com or a@mail.example (https://example.org/x.y)",
      link: "example.net/page?q=1",
    };
    expect(recordText(record).urls).toEqual([
      "Blocked.Unset.test/known-abuse",
      "www.example.com",
      "https://example.org/x.y",
      "example.net/page?q=1",
    ]);
  });

  test("an address without a web scheme is words", () => {
    expect(recordText({ uri: "mailto:a@example.com" })).toEqual({ words: ["mailto:a@example.com"], urls: [] });
  });

  test("a web address of punctuation takes no longer than other words of its length", () => {
    const began = performance.now();
    const { urls } = recordText({
      text: `See https://example.com/${",".repeat(80_000)}a and ${"example.org,".repeat(5)}`,
    });
    expect(performance.now() - began).toBeLessThan(500);
    expect(urls.length).toBe(6);
  });

  test("words after a leading web address are read, and so is every address in them", () => {
    for (const gap of [" ", "\n", "\t"]) {
      const text = `https://ok.example/${gap}some words, then https://second.example/x`;
      expect(recordText({ content: { text } })).toEqual({
        words: [text],
        urls: ["https://ok.example/", "https://second.example/x"],
      });
    }
  });

  test("a text that runs an address into something else without a space is read as both", () => {
    const text = "https://ok.example/)[label](https://second.example/x)";
    const { words, urls } = recordText({ text });
    expect(words).toEqual([text]);
    expect(urls).toContain("https://second.example/x");
  });

  test("an address with brackets in its path is still an address as it is written", () => {
    expect(recordText({ uri: "https://ok.example/Moss_(plant)" }).urls).toContain("https://ok.example/Moss_(plant)");
  });

  test("only a text that is one record link and nothing else is skipped", () => {
    for (const text of [
      "at:// some words https://second.example/x",
      "at://did:plc:abc/sh.unset.card/1 some words https://second.example/x",
      "at:space/ some words https://second.example/x",
      "at://did:plc:abc,https://second.example/x",
    ])
      expect(recordText({ content: { text } })).toEqual({ words: [text], urls: ["https://second.example/x"] });
    for (const uri of [
      "at://did:plc:abc/sh.unset.card/3jzfcijpj2z2a",
      "at://did:web:example.com",
      "at:space/did:plc:abc/sh.unset.space.private/self/did:plc:abc/sh.unset.card/3jzfcijpj2z2a",
    ])
      expect(recordText({ uri })).toEqual({ words: [], urls: [] });
  });

  test("a web address with fewer or other slashes after its scheme is an address, as browsers read it", () => {
    for (const address of ["https:second.example/x", "https:/second.example/x", "HTTPS:\\\\second.example/x"]) {
      expect(recordText({ text: `[a](${address})` }).urls).toEqual([address]);
      expect(recordText({ uri: address })).toEqual({ words: [], urls: [address] });
    }
  });
});
