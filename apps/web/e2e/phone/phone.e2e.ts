// The main flows on a phone, once per profile (playwright.config.ts: iphone in WebKit, pixel in Chromium): sign-in
// and setup, a text card, the card editor, moving a card, the page's look, a community and the Messages box. Runs against
// deploy/environments/chatbrowser; failures leave screenshots in .agents/artifacts/phone/results.
import { crc32, deflateSync } from "node:zlib";
import { type Browser, type CDPSession, devices, expect, type Locator, type Page, test } from "@playwright/test";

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
  // The save bar floats above the bottom navigation, which stays in reach.
  await page.locator("[data-bottom-bar]").getByRole("link", { name: "Dashboard" }).tap({ trial: true, timeout: 5_000 });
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

/** A PNG of one grey, `side` pixels square: the side tells one picture from another once it is drawn. */
function png(side: number) {
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(named));
    return Buffer.concat([head, named, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((side + 1) * side, side);
  for (let row = 0; row < side; row += 1) rows[row * (side + 1)] = 0;
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Each card on the page's board, top to bottom: its words, or the picture it shows, by name, its file's width and its place. */
const boardOf = (on: Page) =>
  on.locator("[data-card-board]").evaluate(async (board) => {
    const cards = [...board.querySelectorAll('[data-slot="card"]')].map(async (card) => {
      const { top } = card.getBoundingClientRect();
      const tile = card.querySelector("[data-picture]");
      if (tile === null)
        return {
          top,
          says: [...card.querySelectorAll("p, [data-slot=empty-description]")]
            .map((line) => line.textContent.trim())
            .join(" "),
        };
      const whole = tile.querySelector("img");
      const cropped = tile.querySelector("svg[role=img]");
      const file = new Image();
      file.src = whole?.src ?? cropped?.querySelector("image")?.href.baseVal ?? "";
      const width = await file.decode().then(
        () => file.naturalWidth,
        () => "not drawn",
      );
      const place = card.querySelector("[data-carousel-count]")?.textContent.trim() ?? "alone";
      return { top, says: `${whole?.alt ?? cropped?.getAttribute("aria-label")} ${width}, ${place}` };
    });
    return (await Promise.all(cards)).sort((a, b) => a.top - b.top).map(({ says }) => says);
  });

/** The buttons and links on the board whose target shares ground with another's, as pairs of names. */
const coveredControls = (on: Page) =>
  on.locator("[data-card-board]").evaluate((board) => {
    const targets = [...board.querySelectorAll("button, a[href]")].map((control) => ({
      name: control.getAttribute("aria-label") ?? control.textContent.trim(),
      box: control.getBoundingClientRect(),
    }));
    return targets.flatMap((one, index) =>
      targets
        .slice(index + 1)
        .filter(
          ({ box }) =>
            one.box.left < box.right &&
            box.left < one.box.right &&
            one.box.top < box.bottom &&
            box.top < one.box.bottom,
        )
        .map((other) => `${one.name} / ${other.name}`),
    );
  });

/** Whether the page is drawn on a light ground or a dark one, by the colour behind its content. */
const groundOf = (on: Page) =>
  on.evaluate(() => {
    const context = new OffscreenCanvas(1, 1).getContext("2d");
    if (context === null) throw new Error("no canvas");
    for (const element of [document.documentElement, document.body]) {
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
    }
    const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
    return alpha < 255 ? "no ground" : red + green + blue > 382 ? "light" : "dark";
  });

/**
 * The picture arrows too faint to see whatever picture lies under them. An opaque ground makes the drawing on it and
 * the edge around it independent of the picture; ground or edge then has to stand out from black and from white.
 */
const faintArrows = (on: Page) =>
  on.locator("[data-carousel-arrows] button").evaluateAll((arrows) => {
    const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("no canvas");
    const read = (colour: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
      const light = [red, green, blue].map((value) => {
        const part = value / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return { alpha, light: 0.2126 * (light[0] ?? 0) + 0.7152 * (light[1] ?? 0) + 0.0722 * (light[2] ?? 0) };
    };
    const contrast = (a: { light: number }, b: { light: number }) =>
      (Math.max(a.light, b.light) + 0.05) / (Math.min(a.light, b.light) + 0.05);
    return arrows.flatMap((arrow) => {
      const style = getComputedStyle(arrow);
      const [ground, edge, drawing] = [style.backgroundColor, style.borderTopColor, style.color].map(read);
      if (ground === undefined || edge === undefined || drawing === undefined) return ["no colours"];
      const least = Math.min(
        contrast(drawing, ground),
        contrast(edge, ground),
        ...["black", "white"].map((picture) =>
          Math.max(contrast(ground, read(picture)), contrast(edge, read(picture))),
        ),
      );
      return ground.alpha === 255 && least >= 3
        ? []
        : [`${arrow.textContent.trim()}: ground ${ground.alpha / 255} opaque, ${least.toFixed(1)}:1`];
    });
  });

test("7. Moved cards and removed pictures are the same once saved, for the member and a visitor, on phone and desktop", async ({
  browser,
}) => {
  test.slow();
  await page.goto(`${WEB}/settings/privacy`);
  await page
    .locator("#privacy-form")
    .getByRole("radio", { name: /^Public/ })
    .check();
  await page.locator('button[form="privacy-form"]').click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

  const mine = `${WEB}/me/@${handle}`;
  const save = async () => {
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  };
  const cards = page.getByRole("article", { name: /^Pictures card/ });
  const form = page.getByRole("dialog", { name: "Edit picture" });
  // The form's buttons are in view as it opens. Playwright scrolls the page when it finds one still moving with the
  // opening form, which moves the form from under the tap; a finger does not.
  const inForm = async (button: string) => {
    await form.getByRole("button", { name: button }).tap({ scroll: "none" });
    await expect(form).toBeHidden();
  };
  const describe = async (words: string) => {
    await form.getByLabel("Description").fill(words);
    await inForm("Done");
  };
  const addCard = async () => {
    await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByText("One picture, a mosaic or a carousel").click();
  };
  const remove = async (card: Locator, name: string) => {
    await card.getByRole("button", { name }).tap();
    await inForm("Remove picture");
  };

  await page.goto(mine);
  await addCard();
  for (const [name, side] of [
    ["mug", 40],
    ["bowl", 60],
    ["stall", 80],
  ] as const) {
    await cards
      .last()
      .locator("input[type=file]")
      .setInputFiles({ name: `${name}.png`, mimeType: "image/png", buffer: png(side) });
    const tile = cards.last().getByRole("button", { name: /^Edit picture \d of \d: no description/ });
    await expect(tile).toBeVisible();
    // The new picture's name and size stand clear of the controls under them.
    const caption = await tile.locator("[data-caption]").boundingBox();
    const controls = await cards.last().locator("[data-carousel-controls]").boundingBox();
    expect((caption?.y ?? 0) + (caption?.height ?? 0)).toBeLessThanOrEqual(controls?.y ?? 0);
    await describe(name);
  }
  await save();

  // A second card uses a picture the first one holds, and moves in front of it.
  await addCard();
  await cards.last().getByRole("button", { name: "From your pictures" }).click();
  await page
    .getByRole("button", { name: /^Use this picture/ })
    .nth(1)
    .click();
  await describe("bowl again");
  await cards
    .last()
    .getByRole("button", { name: /actions$/ })
    .tap();
  await page.getByRole("menuitem", { name: "Move", exact: true }).tap();
  await page.getByRole("menuitem", { name: /^Move earlier/ }).tap();
  await save();

  const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } };
  const signedIn = { ...desktop, storageState: await page.context().storageState() };
  const deskEditor = await (await browser.newContext(signedIn)).newPage();
  const phoneVisitor = await (await browser.newContext()).newPage();
  const deskVisitor = await (await browser.newContext(desktop)).newPage();
  // By DID: the handle was another member's in the run before, and the server remembers whose for a while.
  await phoneVisitor.goto(`https://pds.local.unset.sh/xrpc/com.atproto.identity.resolveHandle?handle=${handle}`);
  const did = /did:plc:[a-z2-7]+/u.exec((await phoneVisitor.locator("body").textContent()) ?? "")?.[0];
  const everyoneSees = async (mineToo: string[], expected: string[]) => {
    for (const [who, on, address, board] of [
      ["the member on the phone", page, mine, mineToo],
      ["the member on a desktop", deskEditor, mine, mineToo],
      ["a visitor on the phone", phoneVisitor, `${WEB}/@${did}`, expected],
      ["a visitor on a desktop", deskVisitor, `${WEB}/@${did}`, expected],
    ] as const) {
      await on.goto(address);
      await expect.poll(() => boardOf(on), who).toEqual(board);
    }
  };
  const words = "First line Second line";
  const moved = [words, "bowl again 60, alone", "mug 40, 1 / 3"];
  await everyoneSees(moved, moved);

  // The first card gives up the picture; the second still shows it.
  await cards.last().getByRole("button", { name: "Next picture" }).tap();
  await remove(cards.last(), "Edit picture 2 of 3: bowl");
  await expect(cards.last().getByRole("button", { name: "Edit picture 2 of 2: stall" })).toBeFocused();
  await save();
  const removed = [words, "bowl again 60, alone", "mug 40, 1 / 2"];
  await everyoneSees(removed, removed);
  for (const visitor of [phoneVisitor, deskVisitor]) {
    expect(await coveredControls(visitor), "controls under another control").toEqual([]);
    await expect(visitor.locator("[data-carousel-arrows] button")).toHaveCount(2);
    for (const colorScheme of ["light", "dark"] as const) {
      await visitor.emulateMedia({ colorScheme });
      await expect.poll(() => groundOf(visitor)).toBe(colorScheme);
      // The buttons fade from one theme's colours to the other's.
      await expect.poll(() => faintArrows(visitor), colorScheme).toEqual([]);
    }
    await visitor.getByRole("button", { name: "Next picture" }).click();
    await expect.poll(() => boardOf(visitor)).toEqual([words, "bowl again 60, alone", "stall 80, 2 / 2"]);
  }

  // A card's last picture goes: the member keeps the empty card, and no visitor sees one.
  await remove(cards.first(), "Edit picture 1 of 1: bowl again");
  await save();
  await everyoneSees([words, "No pictures yet.", "mug 40, 1 / 2"], [words, "mug 40, 1 / 2"]);
  for (const opened of [deskEditor, phoneVisitor, deskVisitor]) await opened.context().close();
});

test("8. A new card is one card, and a removed one stays away, when the answer to its save is lost", async () => {
  const cards = page.getByRole("article", { name: /^Text card/ });
  const save = page.getByRole("button", { name: "Save", exact: true });
  const said = page.getByText("That didn't go through.", { exact: false });
  const words = async () => {
    await page.goto(`${WEB}/me/@${handle}`);
    await expect(cards.first()).toContainText("First line");
    return (await cards.getByRole("textbox").allInnerTexts()).slice(1).map((text) => text.trim());
  };
  /** The next save reaches the server and is written; its answer never reaches the page. */
  const loseAnswer = () =>
    page.evaluate(() => {
      const send = window.fetch.bind(window);
      let lose = true;
      const value = async (...request: Parameters<typeof send>) => {
        const save = request[1]?.method === "POST";
        const answer = await send(...request);
        if (!save || !lose) return answer;
        lose = false;
        throw new TypeError("Failed to fetch");
      };
      Object.defineProperty(window, "fetch", { value, configurable: true, writable: true });
    });
  const addCard = async (text: string) => {
    await page.getByRole("button", { name: "Add a card" }).click();
    await page.getByText("Writing, headings and lists").click();
    await cards.last().getByRole("textbox").tap();
    await page.keyboard.type(text);
  };

  expect(await words()).toEqual([]);
  await addCard("Kiln");
  await loseAnswer();
  await save.click();
  await expect(said).toBeVisible();
  await cards.last().getByRole("textbox").tap();
  await page.keyboard.type("Open ");
  await save.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const once = await words();
  expect(once).toHaveLength(1);
  expect(once[0]).toContain("Open");

  await addCard("Glaze");
  await loseAnswer();
  await save.click();
  await cards.last().focus();
  await cards.last().press("Delete");
  await expect(cards).toHaveCount(2);
  await expect(said).toBeVisible();
  await save.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(await words()).toEqual(once);
});

test("9. One press of Save is enough after a stored card's words are all cleared", async () => {
  const cards = page.getByRole("article", { name: /^Text card/ });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await page.goto(`${WEB}/me/@${handle}`);
  await expect(cards.first()).toContainText("First line");
  const before = await cards.count();
  await page.getByRole("button", { name: "Add a card" }).click();
  await page.getByText("Writing, headings and lists").click();
  await cards.last().getByRole("textbox").click();
  await page.keyboard.type("Soon gone");
  await save.click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await cards.last().getByRole("textbox").click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  // A mouse, held as long as a hand holds it: leaving the words takes the card off the board while the button is down.
  await save.click({ delay: 90 });
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(cards.first()).toContainText("First line");
  await expect(cards).toHaveCount(before);
});

// shortcut: the stack has no community host (the API's GROUP_HOST_URL), so this checks the form on a phone and the
// answer when starting one is unavailable; check the community it starts once the stack runs a host.
test("10. Starting a community from the phone says so when it cannot be started", async () => {
  await page.goto(`${WEB}/communities/new`);
  await page.getByLabel("Name", { exact: true }).fill("Phone club");
  await page.getByLabel("Address").fill(`phone-${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Start community" }).click();
  await expect(page.getByText("Your community could not be started right now. Try again.")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Phone club");
});

test("11. The Messages box opens on the phone and fits its screen", async () => {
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
