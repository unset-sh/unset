import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Browser, chromium, type Page } from "@playwright/test";
import { observe } from "./observe.ts";
import { act, type ActContext, toolsFor } from "./tools.ts";

setDefaultTimeout(20_000);
let browser: Browser;
let page: Page;
const web = new URL("https://staging.unset.sh");

beforeAll(async () => {
  const executablePath = process.env["CHROMIUM_PATH"];
  browser = await chromium.launch(executablePath === undefined ? {} : { executablePath });
});
afterAll(() => browser.close());

async function fresh(html: string) {
  page = await browser.newPage();
  await page.setContent(html);
}
const context = (input: "pointer" | "keyboard" = "pointer"): ActContext => ({
  page,
  input,
  web,
  messages: () => null,
  recoveryKey: () => "EsTc abcd 1234 WXYZ 9f9f qqqq",
  picture: () => null,
  touch: false,
});

describe("act", () => {
  test("clicks and fills by role and name", async () => {
    await fresh(`<label>Bio <input></label><button onclick="this.textContent='Following'">Follow</button>`);
    expect(await act(context(), "click", { role: "button", name: "Follow" })).toBe("ok");
    await act(context(), "fill", { role: "textbox", name: "Bio", text: "Mugs" });
    expect(await page.getByRole("button").textContent()).toBe("Following");
    expect(await page.getByRole("textbox").inputValue()).toBe("Mugs");
  });

  test("reports a control it cannot find as a result, not a crash", async () => {
    await fresh(`<button>Follow</button>`);
    const outcome = await act(context(), "click", { role: "button", name: "Unfollow" });
    expect(outcome.startsWith("failed:")).toBe(true);
  });

  test("keeps a keyboard user to keys and typing", async () => {
    await fresh(`<button>Follow</button>`);
    const outcome = await act(context("keyboard"), "click", { role: "button", name: "Follow" });
    expect(outcome).toBe("click is not something you can do on this device");
    expect(toolsFor("keyboard").map((t) => t.name)).not.toContain("click");
  });

  test("taps a point on the screen, as a finger or mouse would", async () => {
    await fresh(
      `<button style="position:absolute;left:100px;top:200px;width:80px;height:40px" onclick="this.textContent='Tapped'">Tap me</button>`,
    );
    expect(await act(context(), "tap", { x: 140, y: 220 })).toBe("ok");
    expect(await page.getByRole("button").textContent()).toBe("Tapped");
    expect(await act(context(), "tap", { x: 99_999, y: 10 })).toBe("that point is off the screen");
  });

  test("types no more at once than a person would", async () => {
    await fresh(`<input autofocus>`);
    expect(await act(context(), "type", { text: "x".repeat(501) })).toBe("that is more than you would type at once");
    expect(await page.getByRole("textbox").inputValue()).toBe("");
  });

  test("opens only paths on unset", async () => {
    await fresh(`<p>hi</p>`);
    expect(await act(context(), "open", { path: "https://unset.sh/home" })).toBe("use a path such as /home");
    expect(await act(context(), "open", { path: "//unset.sh/home" })).toBe("use a path such as /home");
  });

  test("fills the saved recovery key without showing it to the persona", async () => {
    await fresh(`<label>Recovery key <input></label>`);
    expect(await act(context(), "use_saved_recovery_key", {})).toBe("ok");
    expect(await page.getByRole("textbox").inputValue()).toBe("EsTc abcd 1234 WXYZ 9f9f qqqq");
    const seen = await observe(page, "pointer", null, []);
    expect(seen).not.toContain("1234");
  });
});

describe("observe", () => {
  test("names the address, the outline and the focus for a keyboard user", async () => {
    await fresh(`<h1>Home</h1><button autofocus aria-label="Open menu">≡</button>`);
    await page.getByRole("button").focus();
    const seen = await observe(page, "keyboard", null, ["TypeError: x is undefined"]);
    expect(seen).toContain('heading "Home"');
    expect(seen).toContain('Focus is on: button "Open menu"');
    expect(seen).toContain("TypeError: x is undefined");
  });
});
