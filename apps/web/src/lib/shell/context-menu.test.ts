// The rules for when the site's right-click menu opens and what it offers for a link.
import { describe, expect, test, vi } from "vitest";
import { type ContextProvider, collect, contextActions, linkGroup, opensMenu, sharedAddress } from "./context-menu.ts";

describe("opensMenu", () => {
  test("a plain right-click or the keyboard's menu key opens our menu", () => {
    expect(opensMenu({ shiftKey: false, pointerType: "mouse" })).toBe(true);
    expect(opensMenu({ shiftKey: false })).toBe(true);
  });

  test("Shift keeps the browser's menu", () => {
    expect(opensMenu({ shiftKey: true, pointerType: "mouse" })).toBe(false);
  });

  test("a touch long-press keeps the browser's selection handles", () => {
    expect(opensMenu({ shiftKey: false, pointerType: "touch" })).toBe(false);
  });
});

describe("linkGroup", () => {
  const labels = (href: string) =>
    linkGroup({ href }, () => undefined).flatMap((group) => group.actions.map((a) => a.label));

  test("a web link offers a new tab and copying its address", () => {
    expect(labels("https://unset.sh/a")).toEqual(["Open in new tab", "Copy link address"]);
    expect(labels("mailto:a@example.com")).toHaveLength(2);
  });

  test("an address a page should not open is left to the browser", () => {
    expect(labels("javascript:alert(1)")).toEqual([]);
    expect(labels("data:text/html,x")).toEqual([]);
    expect(labels("not a url")).toEqual([]);
  });

  test("the rows open the parsed address, not the raw attribute", () => {
    const opened: string[] = [];
    const [group] = linkGroup({ href: "https://unset.sh/a b" }, (href) => opened.push(href));
    void group?.actions[0]?.onSelect();
    expect(opened).toEqual(["https://unset.sh/a%20b"]);
  });
});

describe("copying an address", () => {
  const OPENED = "https://unset.sh/@bea.test?bookmark=3lzy2ji4nxx2k#card-3lzz";

  test("leaves out the member's bookmark key and the card it opened, and keeps every other address whole", () => {
    expect(sharedAddress(OPENED)).toBe("https://unset.sh/@bea.test");
    expect(sharedAddress("https://unset.sh/@bea.test?a=1&bookmark=k#card-x")).toBe("https://unset.sh/@bea.test?a=1");
    for (const whole of ["https://unset.sh/@bea.test#about", "https://unset.sh/search?q=a+b&page=2"])
      expect(sharedAddress(whole)).toBe(whole);
  });

  test("from a bookmark in the list copies the plain page, and still opens the bookmark", async () => {
    const [copied, opened]: [string[], string[]] = [[], []];
    vi.stubGlobal("navigator", { clipboard: { writeText: (text: string) => void copied.push(text) } });
    vi.stubGlobal("location", { origin: "https://unset.sh" });
    const [group] = linkGroup({ href: OPENED }, (href) => opened.push(href));
    for (const action of group?.actions ?? []) await action.onSelect();
    expect([opened, copied]).toEqual([[OPENED], ["https://unset.sh/@bea.test"]]);
    copied.length = 0;
    const other = "https://example.com/?bookmark=1#x";
    await linkGroup({ href: other }, () => undefined)[0]?.actions[1]?.onSelect();
    expect(copied).toEqual([other]);
    vi.unstubAllGlobals();
  });
});

describe("collect", () => {
  /** A stand-in for an element in a link, inside a parent that may hold a provider: what `collect` reads of the DOM. */
  function clickedLink(provider: ContextProvider) {
    const parent = { parentElement: null, closest: () => null } as unknown as HTMLElement;
    contextActions(provider)(parent);
    const link = { href: "https://unset.sh/a" };
    return {
      parentElement: parent,
      closest: (selector: string) => (selector === "a[href]" ? link : null),
    } as unknown as Element;
  }
  const labels = (target: Element) =>
    collect(target, "", () => undefined, [])?.groups.flatMap((group) => group.actions.map((a) => a.label));
  const own = { actions: [{ label: "Delete card", onSelect: () => undefined }] };

  test("a link's rows come first, then the rows of what holds it", () => {
    expect(labels(clickedLink(() => ({ groups: [own] })))).toEqual([
      "Open in new tab",
      "Copy link address",
      "Delete card",
    ]);
  });

  test("a provider whose links never leave the page drops the link's rows", () => {
    expect(labels(clickedLink(() => ({ groups: [own], links: false })))).toEqual(["Delete card"]);
  });
});
