import { describe, expect, test } from "vitest";
import type { CardOf } from "#lib/card-board/cards.ts";
import {
  articleHost,
  contactButton,
  linkIcon,
  linkIconName,
  linkLabel,
  linksShow,
  mailtoHref,
  picturesShow,
  publishedDay,
  skillsShown,
} from "./bodies.ts";

const size = (w: number, h: number) => ({ w, h });
const pictures = (count: number, show?: CardOf<"pictures">["show"]): CardOf<"pictures"> => ({
  kind: "pictures",
  surface: "outlined",
  images: Array.from({ length: count }, (_, at) => ({
    image: { uri: `at://did:plc:example/sh.unset.image/${at}`, cid: `cid-${at}` },
    alt: `Picture ${at + 1}`,
  })),
  ...(show === undefined ? {} : { show }),
});

describe("picturesShow", () => {
  test("absent is a carousel, and a chosen show is kept", () => {
    expect(picturesShow(pictures(3), size(2, 1))).toBe("carousel");
    expect(picturesShow(pictures(3, "mosaic"), size(2, 2))).toBe("mosaic");
    expect(picturesShow(pictures(3, "one"), size(3, 2))).toBe("one");
  });

  test("one cell, or one picture, shows the first alone", () => {
    expect(picturesShow(pictures(3, "mosaic"), size(1, 1))).toBe("one");
    expect(picturesShow(pictures(1, "carousel"), size(3, 2))).toBe("one");
  });
});

describe("linksShow", () => {
  const links: CardOf<"links"> = { kind: "links", items: [{ uri: "https://a.example" }] };
  test("absent is a list, one cell is icons only", () => {
    expect(linksShow(links, size(1, 2))).toBe("list");
    expect(linksShow({ ...links, show: "icons" }, size(2, 2))).toBe("icons");
    expect(linksShow(links, size(1, 1))).toBe("icons");
  });
});

describe("link icons and labels", () => {
  test("a chosen icon wins; otherwise the address's site names it, else a website", () => {
    expect(linkIconName("https://bsky.app/profile/ada", "github")).toBe("github");
    expect(linkIconName("https://bsky.app/profile/ada")).toBe("bluesky");
    expect(linkIconName("https://www.github.com/ada")).toBe("github");
    expect(linkIconName("https://ada.leaflet.pub/post")).toBe("leaflet");
    expect(linkIconName("https://mastodon.social/@ada")).toBe("mastodon");
    expect(linkIconName("https://notgithub.com/ada")).toBe("website");
    expect(linkIconName("not an address")).toBe("website");
  });

  test("every name draws one of brand's icons", () => {
    expect(linkIcon({ uri: "https://matrix.to/#/@ada:example.org" })).toBe("tabler:brand-matrix");
    expect(linkIcon({ uri: "https://ada.example", icon: "link" })).toBe("link");
    expect(linkIcon({ uri: "https://tangled.sh/@ada" })).toBe("simple:tangled");
    expect(linkIcon({ uri: "https://leaflet.pub/ada" })).toBe("tabler:world");
  });

  test("a link without a label says its host", () => {
    expect(linkLabel({ uri: "https://www.ada.example/about" })).toBe("ada.example");
    expect(linkLabel({ uri: "https://ada.example", label: "My site" })).toBe("My site");
  });
});

describe("mailtoHref", () => {
  test("one plain address becomes a mailto link", () => {
    expect(mailtoHref("ada@example.com")).toBe("mailto:ada@example.com");
  });

  test("an address that would add a recipient, a header or anything else is not a link", () => {
    for (const address of [
      "ada@example.com?subject=hi",
      "ada@example.com,eve@example.com",
      "ada@example.com&body=x",
      "ada example@example.com",
      "ada@@example.com",
      "ada",
      "javascript:alert(1)//@example.com",
      "ada@example",
    ]) {
      expect(mailtoHref(address), address).toBeUndefined();
    }
  });
});

describe("contactButton", () => {
  test("a label wins, then the preset's, then the address", () => {
    expect(contactButton({ type: "link", uri: "https://cal.example/ada", preset: "book-call" })).toEqual({
      label: "Book a call",
      icon: "tabler:calendar",
    });
    expect(
      contactButton({ type: "link", uri: "https://cal.example/ada", preset: "hire", label: "Work with me" }),
    ).toEqual({ label: "Work with me", icon: "tabler:mail" });
    expect(contactButton({ type: "link", uri: "https://matrix.to/#/@ada:example.org" })).toEqual({
      label: "matrix.to",
      icon: "tabler:brand-matrix",
    });
    expect(contactButton({ type: "email", address: "ada@example.com" })).toEqual({
      label: "Email me",
      icon: "tabler:mail",
    });
  });
});

describe("skillsShown", () => {
  test("the room grows with the card, and fewer skills than room all show", () => {
    expect(skillsShown(9, size(1, 1))).toBe(2);
    expect(skillsShown(9, size(2, 1))).toBe(4);
    expect(skillsShown(9, size(1, 2))).toBe(4);
    expect(skillsShown(9, size(3, 1))).toBe(6);
    expect(skillsShown(3, size(3, 2))).toBe(3);
  });
});

describe("article", () => {
  test("a date is the day in UTC, and anything else is none", () => {
    expect(publishedDay("2026-11-30T23:30:00-05:00")).toBe("1 Dec 2026");
    expect(publishedDay("soon")).toBeUndefined();
    expect(publishedDay(undefined)).toBeUndefined();
  });

  test("the site is the address's host", () => {
    expect(articleHost("https://www.blog.example/a")).toBe("blog.example");
  });
});
