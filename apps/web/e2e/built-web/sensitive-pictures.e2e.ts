// Which pictures of a card marked sensitive the browser asks for. While a member's preferences cannot be read, none is:
// a blurred picture is a downloaded one. Every request for a picture is counted, whatever draws it.
import { type Browser, type BrowserContext, chromium, expect, type Page, test } from "@playwright/test";
import type { OwnedCard } from "../../src/lib/card-board/cards.ts";
import { ORIGIN } from "../../src/test/built-web.ts";
import { ADA, BEN, signIn, startMembers } from "./members.ts";

const cid = "bafyreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
const crop = { aspect: "1:1", x: 0, y: 0, width: 5000, height: 5000 } as const;
const PLAYER = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

/** A picture of `owner`'s by its record key, which its address holds. */
const use = (owner: string, rkey: string) => ({
  image: { uri: `at://${owner}/sh.unset.embed.image/${rkey}`, cid },
  alt: `The ${rkey}`,
});
const cardsOf = (owner: string): OwnedCard[] =>
  (
    [
      { kind: "pictures", surface: "outlined", images: [use(owner, "plain")] },
      {
        kind: "pictures",
        surface: "outlined",
        images: [use(owner, "marked"), { ...use(owner, "marked-cropped"), crop }],
        show: "mosaic",
        labels: ["nudity"],
      },
      {
        kind: "article",
        uri: "https://example.com/post",
        title: "A post",
        cover: { ...use(owner, "marked-cover"), crop },
        labels: ["porn"],
      },
      {
        kind: "projects",
        items: [{ title: "A project", image: use(owner, "marked-project") }],
        labels: ["graphic-media"],
      },
      { kind: "embed", surface: "outlined", uri: PLAYER, title: "A film" },
    ] as const
  ).map((card, index) => ({
    ...card,
    rkey: `3jzfcijpj2z2${"abcde"[index]}`,
    cid,
    layout: { x: (index % 2) * 2, y: Math.floor(index / 2) * 2, w: 2, h: 2 },
  }));
const MARKED = ["marked", "marked-cover", "marked-cropped", "marked-project"];

const all = (choice: "show" | "blur" | "hide") => ({
  nudity: choice,
  sexual: choice,
  porn: choice,
  graphicMedia: choice,
});
const preferences = (sensitivePictures: ReturnType<typeof all>, externalContent: "never" | "click" | "always") => ({
  friendRequests: "anyone",
  followerCount: "only-me",
  sensitivePictures,
  externalContent,
});

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
let context: BrowserContext;
let tab: Page;
/** The pictures asked for, by their record keys, and every address asked of another site. */
let asked: Set<string>;
let outside: string[];
test.beforeAll(async () => {
  members = await startMembers();
  browser = await chromium.launch(members.site.launch);
});
test.beforeEach(async () => {
  members.preferences = null;
  context = await browser.newContext({ viewport: { width: 1280, height: 1600 } });
  tab = await context.newPage();
  asked = new Set();
  outside = [];
  tab.on("request", (request) => {
    const { origin, pathname } = new URL(request.url());
    if (pathname.startsWith("/images/")) asked.add(pathname.split("/")[3] ?? "");
    if (origin.includes("youtube")) outside.push(request.url());
  });
});
test.afterEach(() => context.close());
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

const pictures = () => [...asked].toSorted();
/** Ben's page as Ada reads it, once its script runs and the unmarked picture was asked for. */
async function reader() {
  members.cards = cardsOf(BEN.did);
  await tab.goto(`${ORIGIN}/@${BEN.handle}`, { waitUntil: "networkidle" });
  await expect.poll(pictures).toContain("plain");
}
/** Ada's own page in the editor. */
async function editor() {
  members.cards = cardsOf(ADA.did);
  await tab.goto(`${ORIGIN}/me/@${ADA.handle}`, { waitUntil: "networkidle" });
  await expect.poll(pictures).toContain("plain");
}

test.describe("while the member's preferences cannot be read", () => {
  test("the server's page names no marked picture and offers no player", async () => {
    await signIn(tab, ADA);
    members.cards = cardsOf(BEN.did);
    const html = (await (await tab.goto(`${ORIGIN}/@${BEN.handle}`))?.text()) ?? "";
    const drawn = html.replace(/<script[\s\S]*?<\/script>/g, "");
    expect(drawn).toContain("/plain/");
    expect(drawn).not.toContain("/marked");
    expect(drawn).not.toContain("<iframe");
    expect(drawn).not.toContain('name="address"');
  });

  test("a page asks for no marked picture, and a player is a link", async () => {
    await signIn(tab, ADA);
    await reader();
    await expect(tab.getByRole("img", { name: /^Hidden picture: / })).toHaveCount(4);
    expect(pictures()).toEqual(["plain"]);
    await expect(tab.getByRole("link", { name: "Open on YouTube" })).toHaveAttribute("href", PLAYER);
    await expect(tab.getByRole("button", { name: "Load", exact: true })).toHaveCount(0);
    // They chose nothing that the page could name.
    await expect(tab.getByText("Content from other sites is off")).toHaveCount(0);
    expect(outside).toEqual([]);
  });

  test("the editor asks for none, whichever form is open and whatever is changed in it", async () => {
    await signIn(tab, ADA);
    await editor();
    expect(pictures()).toEqual(["plain"]);

    await tab.getByRole("button", { name: "Edit picture 2 of 2: The marked-cropped" }).click();
    const form = tab.getByRole("dialog", { name: "Edit picture" });
    await form.getByRole("textbox", { name: "Description" }).fill("Something else");
    await form.getByRole("button", { name: "Done" }).click();
    const changed = tab.getByRole("button", { name: "Edit picture 2 of 2: Something else" });
    await changed.click({ button: "right" });
    await tab.getByRole("menuitem", { name: "Move picture up" }).click();
    await expect(tab.getByRole("button", { name: "Edit picture 1 of 2: Something else" })).toBeVisible();

    await tab.getByRole("button", { name: "Edit article: A post" }).click();
    await expect(tab.getByRole("dialog").getByRole("img", { name: "Hidden picture: Porn" })).toBeVisible();
    await tab.getByRole("dialog").getByRole("textbox", { name: "Description" }).last().fill("Another cover");
    await tab.getByRole("dialog").getByRole("button", { name: "Done" }).click();

    await tab.getByRole("button", { name: "Edit project: A project" }).click();
    const project = tab.getByRole("dialog", { name: "Edit project" });
    await expect(project.getByRole("img", { name: "Hidden picture: Graphic violence or gore" })).toBeVisible();
    await expect(project.getByRole("button", { name: "Remove picture" })).toBeEnabled();
    await tab.keyboard.press("Escape");
    await tab.waitForLoadState("networkidle");
    expect(pictures()).toEqual(["plain"]);
  });

  test("taking the last mark off in the editor asks for nothing", async () => {
    await signIn(tab, ADA);
    await editor();
    await tab.getByRole("article").nth(1).dispatchEvent("contextmenu", { clientX: 700, clientY: 400 });
    await tab.getByRole("menuitem", { name: "Sensitive pictures" }).click();
    await tab.getByRole("menuitemcheckbox", { name: "Nudity" }).click();
    await expect(tab.getByRole("button", { name: /^Save/ })).toBeVisible();
    await tab.waitForLoadState("networkidle");
    expect(pictures()).toEqual(["plain"]);
  });

  test("once they can be read, exactly the member's own choices hold", async () => {
    await signIn(tab, ADA);
    await reader();
    expect(pictures()).toEqual(["plain"]);
    members.preferences = preferences({ nudity: "show", sexual: "hide", porn: "hide", graphicMedia: "blur" }, "always");
    await reader();
    await expect.poll(pictures).toEqual(["marked", "marked-cropped", "marked-project", "plain"]);
    await expect(tab.getByRole("img", { name: "The marked", exact: true })).toHaveCount(1);
    await expect(tab.getByRole("img", { name: "Hidden picture: Porn" })).toBeVisible();
    await expect(tab.getByRole("checkbox", { name: "Show picture marked Graphic violence or gore" })).toHaveCount(1);
    await expect.poll(() => outside.length).toBeGreaterThan(0);

    asked.clear();
    await editor();
    await expect.poll(pictures).toEqual(["marked", "marked-cropped", "marked-project", "plain"]);
    await tab.getByRole("button", { name: "Edit article: A post" }).click();
    await expect(tab.getByRole("dialog").getByRole("img", { name: "Hidden picture: Porn" })).toBeVisible();
    await tab.waitForLoadState("networkidle");
    expect(pictures()).not.toContain("marked-cover");
  });
});

test("a guest and a member who never chose keep the blur and the Load button", async () => {
  const kept = async () => {
    await reader();
    await expect.poll(pictures).toEqual([...MARKED, "plain"]);
    await expect(tab.getByRole("checkbox", { name: /^Show picture marked / })).toHaveCount(4);
    await expect(tab.getByRole("button", { name: "Load", exact: true })).toBeVisible();
    expect(outside).toEqual([]);
  };
  await kept();
  await signIn(tab, ADA);
  members.preferences = preferences(all("blur"), "click");
  asked.clear();
  await kept();
  asked.clear();
  await editor();
  await expect.poll(pictures).toEqual([...MARKED, "plain"]);
});
