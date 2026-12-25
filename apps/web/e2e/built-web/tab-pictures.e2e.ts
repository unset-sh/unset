// A community tab whose pictures the API refuses, in a real browser: an <img> that fails cannot say why, so this is
// where the page's one question, its one notice and what a save sends can be seen together.
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import type { OwnedCard } from "../../src/lib/card-board/cards.ts";
import { json, ORIGIN, problem } from "../../src/test/built-web.ts";
import { ADA, signIn, startMembers } from "./members.ts";

const GROUP = { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test" };
const CID = "bafyreictnq2rvyk6l5pd3q33zro6vcvwihtq7qcddieiuhlijlxs5pz6lm";
const NOTICE = "To show this page's pictures, unset needs a fresh sign-in. Sign in again to see them.";
const layout = (at: number) => ({ x: (at % 4) * 1, y: 2 + Math.floor(at / 4), w: 1, h: 1 }) as const;
const PICTURES = Array.from({ length: 12 }, (_, at): OwnedCard => ({
  kind: "pictures",
  surface: "outlined",
  images: [
    {
      image: { uri: `at://${GROUP.did}/sh.unset.embed.image/3jzfcijpj2z${at + 100}`, cid: CID },
      alt: `Ride ${at + 1}`,
    },
  ],
  rkey: `3jzfcijpj2y${at + 100}`,
  cid: CID,
  layout: layout(at),
}));
const TEXT: OwnedCard = {
  kind: "text",
  text: "Meet at the bridge",
  rkey: "3jzfcijpj2z2a",
  cid: CID,
  layout: { x: 0, y: 0, w: 4, h: 2 },
};

let members: Awaited<ReturnType<typeof startMembers>>;
let browser: Browser;
/** What the API says of every picture, the pictures it was asked for, and what was saved. */
let refusal: readonly [number, string];
const asked: string[] = [];
const saved: unknown[] = [];
/** The pictures a page's script asked about, apart from those its <img>s asked for. */
const questions: string[] = [];

test.beforeAll(async () => {
  members = await startMembers();
  browser = await chromium.launch(members.site.launch);
  members.also = ({ method, path, token, body }) => {
    if (path.startsWith(`/users/${GROUP.did}/images/`)) {
      asked.push(path);
      return problem(...refusal);
    }
    const cards = [TEXT, ...PICTURES];
    if (path === `/communities/${GROUP.handle}`) return json({ ...GROUP, about: { displayName: "Riders" } });
    if (path === `/communities/${GROUP.did}/tabs/public`)
      return json({ cards: cards.map(({ rkey: _rkey, cid: _cid, ...card }) => card) });
    if (token === undefined) return undefined;
    if (path === `/me/communities/${GROUP.did}`)
      return json({
        did: GROUP.did,
        status: "member",
        tabs: ["public", "members", "admins"],
        joinPolicy: "open",
        admits: false,
      });
    if (path === `/communities/${GROUP.did}/members`)
      return json({ data: [{ did: ADA.did, roles: ["admin", "member"] }] });
    if (path === `/communities/${GROUP.did}/tabs/members`)
      return json({ cards: cards.map(({ rkey: _rkey, cid: _cid, ...card }) => card) });
    if (path === `/communities/${GROUP.did}/tabs/members/documents`) {
      if (method === "GET") return json({ cards });
      const { documents } = JSON.parse(body.toString("utf8")) as { documents: { rkey: string; cid: string }[] };
      saved.push(...documents);
      const each = documents.map(({ rkey, cid }, index) => ({ rkey, cid, index }));
      return json({ saved: each, deleted: [], conflicts: [], refused: [] });
    }
    return undefined;
  };
});
test.beforeEach(() => {
  refusal = [403, "scope_missing"];
  asked.length = 0;
  saved.length = 0;
  questions.length = 0;
});
test.afterAll(async () => {
  await browser?.close();
  await members?.site.stop();
});

async function opened(width: number, query = "?tab=members", signedIn = true) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const tab = await context.newPage();
  tab.on("request", (request) => {
    if (request.resourceType() === "fetch" && request.url().includes("/images/")) questions.push(request.url());
  });
  if (signedIn) await signIn(tab, ADA);
  await tab.goto(`${ORIGIN}/communities/${GROUP.handle}${query}`);
  await expect(tab.getByText("Meet at the bridge").first()).toBeVisible();
  return tab;
}
const notice = (tab: Page) => tab.getByText(NOTICE);
/** Brings every picture into view, as a browser asks for one only then. */
async function seeAll(tab: Page) {
  for (let at = 0; at < 12; at += 1)
    await tab.getByRole("img", { name: `Ride ${at + 1}`, exact: true }).scrollIntoViewIfNeeded();
}

for (const width of [1280, 390])
  test(`at ${width} px a tab opens without its pictures and offers one fresh sign-in`, async () => {
    const tab = await opened(width);
    await expect(notice(tab)).toHaveCount(1);
    await seeAll(tab);
    // Longer than a tile waits before it asks once more.
    await tab.waitForTimeout(9_000);
    await expect(notice(tab)).toHaveCount(1);
    await expect(tab.getByRole("button", { name: "Sign in again" })).toHaveCount(1);
    // Each picture once, and the page's one question.
    expect(questions).toHaveLength(1);
    expect(asked.length).toBeLessThanOrEqual(PICTURES.length + 1);
    expect(tab.url()).toBe(`${ORIGIN}/communities/${GROUP.handle}?tab=members`);
    const next = tab.locator('form[action^="/login/again"] input[name="next"]');
    await expect(next).toHaveValue(`/communities/${GROUP.handle}?tab=members`);
    await tab.evaluate(() => scrollTo(0, 0));
    await tab.screenshot({ path: test.info().outputPath("tab.png"), fullPage: true });
    await tab.context().close();
  });

for (const [status, code] of [
  [404, "not_found"],
  [503, "pds_unreachable"],
] as const)
  test(`pictures refused with ${code} offer no sign-in, and are not asked for without end`, async () => {
    refusal = [status, code];
    const tab = await opened(1280);
    await seeAll(tab);
    await tab.waitForTimeout(10_000);
    const before = asked.length;
    // Each twice, and three questions.
    expect(before).toBeLessThanOrEqual(2 * PICTURES.length + 3);
    expect(questions).toHaveLength(3);
    await tab.waitForTimeout(9_000);
    expect(asked.length).toBe(before);
    await expect(notice(tab)).toHaveCount(0);
    await tab.context().close();
  });

test("a visitor's failed pictures offer no fresh sign-in", async () => {
  refusal = [404, "not_found"];
  const tab = await opened(1280, "", false);
  await seeAll(tab);
  await tab.waitForTimeout(10_000);
  await expect(notice(tab)).toHaveCount(0);
  expect(questions).toEqual([]);
  expect(asked.length).toBeLessThanOrEqual(2 * PICTURES.length);
  await tab.context().close();
});

for (const width of [1280, 390])
  test(`at ${width} px an admin saves a text while the pictures cannot be shown, and no picture is touched`, async () => {
    const tab = await opened(width, "?tab=members&edit");
    await expect(notice(tab)).toHaveCount(1);
    await tab.screenshot({ path: test.info().outputPath("editor.png"), fullPage: true });
    const words = tab.getByRole("article").filter({ hasText: "Meet at the bridge" });
    await words.click({ button: "right" });
    await tab.getByRole("menuitem", { name: /Edit as Markdown/ }).click();
    await tab.getByRole("textbox", { name: "Edit as Markdown" }).fill("Meet at the station");
    await tab.getByRole("button", { name: "Apply to card" }).click();
    await tab.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(() => saved).toHaveLength(1);
    expect(saved).toMatchObject([{ rkey: TEXT.rkey, text: "Meet at the station" }]);
    await expect(tab.getByRole("article")).toHaveCount(PICTURES.length + 1);
    await tab.context().close();
  });
