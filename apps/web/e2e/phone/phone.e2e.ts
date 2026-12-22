// The main flows on a phone, once per profile (playwright.config.ts: iphone in WebKit, pixel in Chromium): sign-in
// and setup, a text card, the card editor, moving a card, the page's look, a community and the Messages box. Runs against
// deploy/environments/chatbrowser; failures leave screenshots in .agents/artifacts/phone/results.
import { type Browser, type CDPSession, expect, type Page, test } from "@playwright/test";

const WEB = "https://local.unset.sh";
const IFRAME = 'iframe[title="Messages"]';
const env = (key: string) => process.env[key] ?? "";

type Point = { x: number; y: number };

test.describe.configure({ mode: "serial" });

// shortcut: the phones reuse the no-JavaScript test's members 4 and 5 and run before it (projects run in config
// order), so setup still meets new members; give them their own once the stack serves more tester names (compose.yaml, new-secrets.sh, services/atproto).
let page: Page;
let handle: string;
let password: string;

test.beforeAll(async ({ browser }, info) => {
  const n = info.project.name === "iphone" ? 4 : 5;
  handle = env(`MEMBER_${n}_HANDLE`);
  password = env(`MEMBER_${n}_PASSWORD`);
  page = await (await browser.newContext()).newPage();
});

test.afterAll(async () => {
  await page.context().close();
});

/** The editor of the Text card this test posts, on the member's own page. */
const editor = () => page.getByRole("textbox", { name: /^Text card/u }).filter({ hasText: "Second line" });

/** Selects `word` in the editor as a long-press does: a DOM range the editor takes up on selectionchange. */
async function selectWord(word: string) {
  await editor().tap();
  await editor().evaluate((root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(word) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      return;
    }
  }, word);
}

/**
 * A finger pressing at `from` for a long-press, then dragging to `to`. Chromium takes real touches through CDP. WebKit
 * has no CDP in Playwright and no Touch constructor on macOS, so touch pointer events are dispatched in the page.
 */
async function touchDrag(browser: Browser, from: Point, to: Point) {
  const steps = Array.from({ length: 8 }, (_, i) => ({
    x: from.x + ((to.x - from.x) * (i + 1)) / 8,
    y: from.y + ((to.y - from.y) * (i + 1)) / 8,
  }));
  if (browser.browserType().name() === "chromium") {
    const cdp: CDPSession = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", point?: Point) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: point === undefined ? [] : [point] });
    await touch("touchStart", from);
    await page.waitForTimeout(700);
    for (const step of steps) await touch("touchMove", step);
    await touch("touchEnd");
    return;
  }
  await page.evaluate(
    async ({ from, steps }) => {
      const target = document.elementFromPoint(from.x, from.y) ?? document.body;
      const fire = (type: string, { x, y }: Point) =>
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            pointerType: "touch",
            isPrimary: true,
            clientX: x,
            clientY: y,
          }),
        );
      fire("pointerdown", from);
      await new Promise((done) => setTimeout(done, 700));
      for (const step of steps) fire("pointermove", step);
      fire("pointerup", steps.at(-1) ?? from);
    },
    { from, steps },
  );
}

test("1. A new member signs in on the phone and finishes setup", async () => {
  expect(page.viewportSize()?.width).toBeLessThan(500);
  await page.goto(`${WEB}/login`);
  await page.getByRole("textbox").first().fill(handle);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/pds\.local\.unset\.sh/);
  await page.locator("input[type=password]").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  const consent = page.getByRole("button", { name: /authorize|accept|allow/i });
  const agree = page.getByRole("button", { name: "Agree and continue" });
  await expect(consent.or(agree).first()).toBeVisible();
  if (await consent.isVisible()) await consent.click();
  await agree.click();
  await page.getByLabel("Display name").fill("Phone Tester");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(/\/setup\/privacy$/u);
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByRole("link", { name: "Skip for now" }).click();
  await expect(page.getByRole("heading", { name: "Set up messages" })).toBeVisible();
  await page.goto(`${WEB}/home`);
  await expect(page.getByRole("heading", { name: "Hi, Phone Tester" })).toBeVisible();
});

test("2. A text card is posted from the phone", async () => {
  await page.goto(`${WEB}/me/@${handle}`);
  await page.getByRole("button", { name: "Add a card" }).click();
  await page.getByText("Writing, headings and lists").click();
  await page
    .getByRole("textbox", { name: /^Text card/u })
    .last()
    .tap();
  await page.keyboard.type("First line");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second line");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeHidden();
  await page.reload();
  await expect(editor()).toContainText("First line");
});

test("3. The editor's toolbar for selected words stays clear of the phone's own selection menu", async () => {
  await page.goto(`${WEB}/me/@${handle}`);
  await selectWord("Second");
  const toolbar = page.locator(".milkdown-toolbar");
  await expect(toolbar).toBeVisible();
  const { bar, words, view } = await toolbar.evaluate((element) => {
    const rect = ({ top, bottom, left, right }: DOMRect) => ({ top, bottom, left, right });
    const viewport = window.visualViewport;
    return {
      bar: rect(element.getBoundingClientRect()),
      words: rect(getSelection()?.getRangeAt(0).getBoundingClientRect() ?? new DOMRect()),
      view: {
        top: viewport?.offsetTop ?? 0,
        left: viewport?.offsetLeft ?? 0,
        bottom: (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight),
        right: (viewport?.offsetLeft ?? 0) + (viewport?.width ?? innerWidth),
      },
    };
  });
  expect(bar.top).toBeGreaterThanOrEqual(view.top);
  expect(bar.left).toBeGreaterThanOrEqual(view.left);
  expect(bar.bottom).toBeLessThanOrEqual(view.bottom);
  expect(bar.right).toBeLessThanOrEqual(view.right);
  // iOS's edit menu and Android's selection toolbar open within about 56px above or below the selected words.
  const clear = bar.bottom <= words.top - 56 || bar.top >= words.bottom + 56;
  expect(clear, `toolbar ${bar.top}–${bar.bottom}, words ${words.top}–${words.bottom}`).toBe(true);
});

test("4. A block is dragged by touch to another place in the card", async ({ browser }) => {
  test.fail(
    true,
    "the editor has no finger drag: phones start no native drag from a press in editable words; Move up and Move down in the menu move a block (finger drag is a feature for later)",
  );
  await page.goto(`${WEB}/me/@${handle}`);
  const lines = editor().locator("p");
  await expect(lines).toHaveText(["First line", "Second line"]);
  const [first, second] = [await lines.nth(0).boundingBox(), await lines.nth(1).boundingBox()];
  if (first === null || second === null) throw new Error("the card's lines have no box");
  await touchDrag(
    browser,
    { x: second.x + second.width - 8, y: second.y + second.height / 2 },
    { x: first.x + first.width - 8, y: first.y + 2 },
  );
  await expect(lines).toHaveText(["Second line", "First line"], { timeout: 5_000 });
});

test("5. A card moves one place, and keeps the size chosen for it while the phone shows it smaller", async () => {
  await page.goto(`${WEB}/me/@${handle}`);
  const cards = page.getByRole("article", { name: /^Text card/ });
  for (const words of ["Second card", "Third card"]) {
    await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByText("Writing, headings and lists").click();
    await cards.last().getByRole("textbox").tap();
    await page.keyboard.type(words);
  }
  const third = cards.filter({ hasText: "Third card" });
  const choose = async (menu: string, row: string | RegExp) => {
    await third.getByRole("button", { name: /actions$/ }).tap();
    await page.getByRole("menuitem", { name: menu, exact: true }).tap();
    await page
      .getByRole("menuitem", { name: row })
      .or(page.getByRole("menuitemradio", { name: row }))
      .tap();
    await expect(page.getByRole("menu")).toHaveCount(0);
  };
  await choose("Size", "3 wide, 3 tall");
  await expect(third).toHaveAccessibleName(/3 wide, 3 tall, shown 2 wide, 2 tall on this screen/);
  await choose("Move", /^Move earlier/);
  await expect(cards).toContainText(["First line", "Third card", "Second card"]);
  await page.getByRole("button", { name: "Discard changes" }).tap();
});

test("6. A colour for the page is chosen by touching its name or its radio", async () => {
  await page.goto(`${WEB}/settings/appearance`);
  await page.getByText("Orange", { exact: true }).tap();
  await expect(page.getByRole("radio", { name: "Orange" })).toBeChecked();
  await page.getByRole("radio", { name: "Violet" }).tap();
  await expect(page.getByRole("radio", { name: "Violet" })).toBeChecked();
  await expect(page).toHaveURL(`${WEB}/settings/appearance`);
  await page.getByRole("button", { name: "Save your page's look" }).tap();
  await expect(page.getByRole("status").filter({ hasText: "Saved. Your page shows it now." })).toBeVisible();
  await page.getByText("Green", { exact: true }).tap();
  await expect(page.getByText("Saved. Your page shows it now.")).toHaveCount(0);
});

// shortcut: the stack has no community host (the API's GROUP_HOST_URL), so this checks the form on a phone and the
// answer when starting one is unavailable; check the community it starts once the stack runs a host.
test("7. Starting a community from the phone says so when it cannot be started", async () => {
  await page.goto(`${WEB}/communities/new`);
  await page.getByLabel("Name", { exact: true }).fill("Phone club");
  await page.getByLabel("Address").fill(`phone-${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Start community" }).click();
  await expect(page.getByText("Your community could not be started right now. Try again.")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Phone club");
});

test("8. The Messages box opens on the phone and fits its screen", async () => {
  await page.goto(`${WEB}/home`);
  await page
    .getByRole("link", { name: /^Messages/ })
    .last()
    .click();
  const frame = page.locator(IFRAME);
  await expect(frame).toBeVisible();
  const box = page.frameLocator(IFRAME);
  // A member with no unset.sh passkey is asked for a way to confirm before chat is set up.
  await expect(box.getByText("Add a way to confirm first")).toBeVisible();
  const size = page.viewportSize();
  const rect = await frame.boundingBox();
  expect(rect?.x).toBeGreaterThanOrEqual(0);
  expect((rect?.x ?? 0) + (rect?.width ?? 0)).toBeLessThanOrEqual(size?.width ?? 0);
  expect((rect?.y ?? 0) + (rect?.height ?? 0)).toBeLessThanOrEqual(size?.height ?? 0);
});
