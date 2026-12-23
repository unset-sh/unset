// The private chat in a real browser: two members sign in, set chat up in the box framed from unset.cc, message each
// other and return in new browsers. Runs against deploy/environments/chatbrowser with a virtual WebAuthn authenticator
// (with PRF) per member. Screenshots go to .agents/artifacts/private-chat/browser/.
import { writeFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import {
  type Browser,
  type BrowserContext,
  type CDPSession,
  expect,
  type FrameLocator,
  type Page,
  test,
} from "@playwright/test";

const WEB = "https://local.unset.sh";
const CHAT = "https://local.unset.cc";
const SHOTS = new URL("../../../.agents/artifacts/private-chat/browser/", import.meta.url).pathname;
const env = (key: string) => process.env[key] ?? "";

type Credential = { readonly signCount: number };
type Member = {
  readonly handle: string;
  readonly password: string;
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  authenticator: string;
  did?: string;
  recoveryKey?: string;
};

async function authenticator(page: Page, credentials: readonly Credential[] = []) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  });
  for (const credential of credentials)
    await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: credential as never });
  return { cdp, authenticatorId };
}

/** Each Matrix call the browsers made ("METHOD /path"), and those the edge refused: answered by the door, not Synapse. */
const matrixCalls = new Set<string>();
const refused = new Set<string>();
function watchMatrix(context: BrowserContext) {
  context.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin !== CHAT || !/^\/_(matrix|synapse)\//u.test(url.pathname)) return;
    const call = `${response.request().method()} ${url.pathname}`;
    matrixCalls.add(call);
    if (!response.headers()["server"]?.startsWith("Synapse/")) refused.add(call);
  });
}

async function openBrowser(
  browser: Browser,
  member: Pick<Member, "handle" | "password">,
  credentials: Credential[] = [],
) {
  const context = await browser.newContext();
  watchMatrix(context);
  const page = await context.newPage();
  const { cdp, authenticatorId } = await authenticator(page, credentials);
  return Object.assign(member, { context, page, cdp, authenticator: authenticatorId }) as Member;
}

const credentialsOf = async (member: Member): Promise<Credential[]> =>
  (await member.cdp.send("WebAuthn.getCredentials", { authenticatorId: member.authenticator })).credentials;

/** A screenshot under .agents/artifacts; recovery keys are masked, even these throwaway ones. */
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `${SHOTS}${name}.png`,
    mask: [box(page).getByLabel(/recovery key/i), page.getByLabel(/recovery key/i)],
  });

/** unset.sh's sign-in through the member's PDS: handle, the PDS's password page, its consent, back on unset.sh. */
async function signIn(member: Member) {
  const { page } = member;
  await page.goto(`${WEB}/login`);
  await page.getByRole("textbox").first().fill(member.handle);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/pds\.local\.unset\.sh/);
  await page.locator("input[type=password]").fill(member.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  const consent = page.getByRole("button", { name: /authorize|accept|allow/i });
  await expect(consent.or(page.locator(`a[href^="${CHAT}"]`)).first()).toBeVisible();
  if (await consent.isVisible()) await consent.click();
  await page.waitForURL((url) => url.origin === WEB && !url.pathname.startsWith("/login"));
  // A new member agrees to the terms first (the setup gate); a returning one goes straight on.
  const agree = page.getByRole("button", { name: "Agree and continue" });
  if (await agree.isVisible()) {
    await agree.click();
    await expect(agree).toBeHidden();
  }
}

/** Settings › Security: the member's first unset.sh passkey, within ten minutes of signing in. */
async function addWebPasskey(member: Member) {
  const { page } = member;
  await page.goto(`${WEB}/settings/security`);
  await page.getByRole("button", { name: "Add a passkey or security key" }).click();
  await expect(page.getByRole("button", { name: "Remove" })).toBeVisible();
}

const IFRAME = 'iframe[title="Messages"]';
const box = (page: Page): FrameLocator => page.frameLocator(IFRAME);
const FIGMA = `${SHOTS}figma/`;

/** The toolbar's Messages icon: it opens and closes the box's recent-chat menu. */
async function openBox(page: Page) {
  await page.getByRole("link", { name: /^Messages/ }).click();
  await expect(page.locator(IFRAME)).toBeVisible();
}

/** Waits until the shell has sized the frame `width` wide: it follows the box's layout message a moment later. */
const framed = (page: Page, width: number) =>
  expect.poll(async () => (await page.locator(IFRAME).boundingBox())?.width).toBe(width);

/** Its menu's rows, or that it has none: what the box shows once it is unlocked. */
const rowsOf = (frame: FrameLocator) =>
  frame
    .getByRole("listitem")
    .getByRole("button")
    .first()
    .or(frame.getByText(/^No conversations yet/));

/** The box from its menu, unlocked with the chat passkey (a new browser's box starts locked). */
async function readyBox(page: Page, shots?: string) {
  const frame = box(page);
  const unlock = frame.getByRole("button", { name: "Unlock messages" });
  await expect(unlock.or(rowsOf(frame)).first()).toBeVisible();
  if (!(await unlock.isVisible())) return;
  if (shots !== undefined) await page.screenshot({ path: `${FIGMA}${shots}_locked.png` });
  await unlock.click();
  const withPasskey = frame.getByRole("button", { name: "Unlock with passkey" });
  await expect(frame.getByRole("button", { name: "Use recovery key" })).toBeVisible();
  if (shots !== undefined) await page.screenshot({ path: `${FIGMA}${shots}_unlock.png` });
  await withPasskey.click();
  await expect(withPasskey).toBeHidden();
  await expect(rowsOf(frame)).toBeVisible();
  await expect(page.locator(IFRAME)).toBeVisible();
}

/**
 * Chat's first setup: Continue setup opens a unset.cc tab that returns to this page, where setup runs (so this page's
 * authenticator makes the chat passkey): the unset.sh passkey, the recovery key, then a chat passkey.
 */
async function setUpChat(member: Member, name: string) {
  const { page } = member;
  await page.goto(`${WEB}/home`);
  const reminder = page.getByRole("link", { name: "Messages, setup not finished" });
  await expect(reminder).toBeVisible();
  if (name === "1-a") await page.screenshot({ path: `${FIGMA}desktop_setup_closed.png` });
  await openBox(page);
  const frame = box(page);
  const confirmInBox = frame.getByRole("button", { name: "Confirm it's you" });
  const setUp = frame.getByRole("button", { name: "Continue setup" });
  await expect(confirmInBox.or(setUp).first()).toBeVisible();
  if (await confirmInBox.isVisible()) await confirmInBox.click();
  await expect(setUp).toBeVisible();
  if (name === "1-a") await page.screenshot({ path: `${FIGMA}desktop_setup.png` });
  const [tab] = await Promise.all([page.waitForEvent("popup"), setUp.click()]);
  expect(tab.url()).toBe(`${CHAT}/setup?return=%2Fhome`);
  await tab.close();

  await page.goto(`${CHAT}/setup?return=%2Fhome`);
  const confirm = page.getByRole("button", { name: "Confirm it's you" });
  const key = page.getByLabel("Recovery key");
  await expect(confirm.or(key).first()).toBeVisible();
  if (await confirm.isVisible()) await confirm.click();
  await expect(key).toBeVisible();
  member.recoveryKey = await key.inputValue();
  expect(member.recoveryKey.length).toBeGreaterThan(20);
  await shot(page, `${name}-recovery-key`);
  await page.getByRole("button", { name: "I've saved my recovery key" }).click();
  // Its explanation opens in place: the passkey stays offered.
  await page.getByText("Which passkey?").click();
  await expect(page.getByText("does not replace your recovery key")).toBeVisible();
  await page.getByRole("button", { name: "Use your passkey" }).click();
  await expect(page.getByRole("link", { name: "Back to home" })).toBeVisible();
  await shot(page, `${name}-chat-passkey-added`);

  await page.goto(`${WEB}/home`);
  await expect(page.getByRole("link", { name: "Messages", exact: true })).toBeVisible();
  await openBox(page);
  // Right after setup the unset.sh step-up is still fresh, and the box still asks for the chat passkey.
  await readyBox(page);
}

test.describe.configure({ mode: "serial" });
// A call the edge refuses fails what the member was doing, often with no sign of it (a sync that never starts): the
// browser's calls are checked here, as the Bun tests check the page's own (apps/chat/test/matrix-calls.ts).
test.afterEach(() => expect([...refused], "Matrix calls the edge refused").toEqual([]));
test.afterAll(() => {
  if (process.env["MATRIX_CALLS_OUT"]) writeFileSync(process.env["MATRIX_CALLS_OUT"], [...matrixCalls].join("\n"));
});

const a = { handle: env("MEMBER_1_HANDLE"), password: env("MEMBER_1_PASSWORD") } as Member;
const b = { handle: env("MEMBER_2_HANDLE"), password: env("MEMBER_2_PASSWORD") } as Member;
/** A member who signs in and makes their page private, and never opens chat. */
const c = { handle: env("MEMBER_3_HANDLE"), password: env("MEMBER_3_PASSWORD") } as Member;

test("1. member A signs in, adds a passkey and sets chat up in the box", async ({ browser }) => {
  await openBrowser(browser, a);
  await signIn(a);
  await addWebPasskey(a);
  await setUpChat(a, "1-a");
});

test("2. member B does the same in another browser", async ({ browser }) => {
  await openBrowser(browser, b);
  await signIn(b);
  await addWebPasskey(b);
  await setUpChat(b, "2-b");
});

/**
 * The same member in a browser that keeps nothing: cookies and storage cleared, the page reloaded, the authenticator
 * kept. A new context with copied credentials would not do: Chromium's virtual authenticator (1248) answers no PRF
 * for a credential added with WebAuthn.addCredential.
 */
async function forgetBrowser(member: Member) {
  type Tree = { frame: { id: string; url: string }; childFrames?: Tree[] };
  const all = (tree: Tree): Tree["frame"][] => [tree.frame, ...(tree.childFrames ?? []).flatMap(all)];
  const { frameTree } = (await member.cdp.send("Page.getFrameTree")) as { frameTree: Tree };
  const keys: string[] = [];
  for (const frame of all(frameTree).filter((f) => f.url.startsWith(CHAT)))
    keys.push((await member.cdp.send("Storage.getStorageKeyForFrame", { frameId: frame.id })).storageKey);
  expect(keys.length, "the box is open, so its partitioned storage can be named").toBeGreaterThan(0);
  await member.page.goto("about:blank");
  await member.context.clearCookies();
  for (const origin of [WEB, CHAT, "https://pds.local.unset.sh"])
    await member.cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
  for (const storageKey of keys)
    await member.cdp.send("Storage.clearDataForStorageKey", { storageKey, storageTypes: "all" });
}

/** Every assertion either authenticator made: each WebAuthn get or create bumps one credential's signCount. */
const signCount = async (member: Member) =>
  (await credentialsOf(member)).reduce((sum, credential) => sum + credential.signCount, 0);

/** Settings › Privacy: `level` (its label), chosen and saved. */
async function choosePrivacy(member: Member, level: string) {
  await member.page.goto(`${WEB}/settings/privacy`);
  const page = member.page.getByRole("region", { name: "Page audience" });
  await page.getByLabel(level).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel(level)).toBeChecked();
}

/** `member` follows `other` from their profile: a new member may start a conversation only with someone who follows them. */
async function follow(member: Member, other: Member) {
  await member.page.goto(`${WEB}/@${other.handle}`);
  await member.page.getByRole("button", { name: /^Follow / }).click();
  await expect(member.page.getByRole("button", { name: /^Following / })).toBeVisible();
}

/** Presses Load older messages, as a member would, until `text` shows: a new browser opens at the latest page. */
async function seeInHistory(frame: FrameLocator, text: string) {
  const older = frame.getByRole("button", { name: "Load older messages" });
  await expect(async () => {
    if (await older.isVisible()) await older.click();
    await expect(frame.getByRole("list", { name: "Messages" })).toContainText(text, { timeout: 2_000 });
  }).toPass();
}

/** Presses Message on the open profile; the box opens that chat's window, signing in first on a fresh page. */
async function openChatWith(member: Member) {
  const before = await signCount(member);
  await member.page.getByRole("link", { name: /^Message / }).click();
  await expect(box(member.page).getByRole("button", { name: "Minimise conversation" })).toBeVisible();
  expect(await signCount(member)).toBe(before);
}

test("3. A messages B from B's profile; B accepts; they talk; the badge on unset.sh counts", async () => {
  // A new browser reads history only from the key backup, so the test checks A's browser backed the keys up, which it
  // does as each key is made (apps/chat matrix/client.ts), before scenario 4 forgets A.
  const backedUp: string[] = [];
  a.context.on("response", (r) => {
    if (r.request().method() === "PUT" && r.url().includes("/room_keys/keys") && r.ok()) backedUp.push(r.url());
  });
  await follow(b, a);
  // B has never saved a profile or chosen who sees their page: the page and its Message button are there anyway.
  await a.page.goto(`${WEB}/@${b.handle}`);
  await openChatWith(a);
  const boxA = box(a.page);
  const request = boxA.getByRole("button", { name: "Send a request" });
  const intro = "Hi B, it's A from the climbing group.";
  await boxA.getByLabel("Say what it's about (optional)").fill(intro);
  await expect(boxA.getByText(`${intro.length}/500`)).toBeVisible();
  await request.click();
  await expect(boxA.getByRole("list", { name: "Messages" })).toContainText(intro);
  await shot(a.page, "3-a-request-sent");

  await b.page.goto(`${WEB}/home`);
  await openBox(b.page);
  const boxB = box(b.page);
  await boxB.getByRole("button", { name: /wants to message you/i }).click();
  // The intro, decrypted on B's side, before B answers.
  await expect(boxB.getByRole("blockquote")).toHaveText(intro);
  await shot(b.page, "3-b-request-with-intro");
  await boxB.getByRole("button", { name: "Accept" }).click();
  await boxB.getByLabel("Message", { exact: true }).fill("Hello A, request accepted.");
  await boxB.getByRole("button", { name: "Send" }).click();
  await expect(boxA.getByRole("list", { name: "Messages" })).toContainText("Hello A, request accepted.");
  // Shift+Enter starts a new line and Enter sends.
  const composerA = boxA.getByLabel("Message", { exact: true });
  await composerA.fill("Hello B,");
  await composerA.press("Shift+Enter");
  await composerA.pressSequentially("nice to meet you.");
  await expect(composerA).toHaveValue("Hello B,\nnice to meet you.");
  await composerA.press("Enter");
  await expect(composerA).toHaveValue("");
  await expect(boxB.getByRole("list", { name: "Messages" })).toContainText("Hello B, nice to meet you.");
  await shot(b.page, "3-b-conversation");

  // An http(s) address is a link that opens apart; any other scheme and any markup stay text.
  await composerA.fill("Map: https://example.com/hall. Not javascript:alert(1) or <b>bold</b>");
  await composerA.press("Enter");
  const link = boxB.getByRole("link", { name: "https://example.com/hall" });
  await expect(link).toHaveAttribute("href", "https://example.com/hall");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
  await expect(boxB.getByRole("list", { name: "Messages" })).toContainText("javascript:alert(1) or <b>bold</b>");
  await expect(boxB.getByRole("list", { name: "Messages" }).getByRole("link")).toHaveCount(1);

  // B reacts to A's message from the keyboard and replies to it; A sees both, and the quote moves to the original.
  const helloOf = (frame: FrameLocator) =>
    frame
      .getByRole("list", { name: "Messages" })
      .getByRole("listitem")
      .filter({ hasText: "nice to meet you." })
      .first();
  await helloOf(boxB).getByRole("button", { name: "React to this message" }).press("Enter");
  await boxB.getByRole("button", { name: "Thumbs up" }).press("Enter");
  await expect(helloOf(boxA).getByRole("button", { name: /^Thumbs up: 1/ })).toHaveAttribute("aria-pressed", "false");
  await expect(helloOf(boxB).getByRole("button", { name: /^Thumbs up: 1 You/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await helloOf(boxB).getByRole("button", { name: "Reply to this message" }).click();
  await expect(boxB.getByText("Replying to")).toBeVisible();
  await boxB.getByLabel("Message", { exact: true }).fill("Same here.");
  await boxB.getByLabel("Message", { exact: true }).press("Enter");
  const quote = boxA.getByRole("button", { name: /^Reply to You\s+Hello B,/ });
  await expect(quote).toBeVisible();
  await quote.click();
  await expect(helloOf(boxA)).toBeFocused();
  await shot(a.page, "3-a-reaction-and-reply");

  // The picker closes once focus leaves it.
  await helloOf(boxB).getByRole("button", { name: "React to this message" }).press("Enter");
  await expect(boxB.getByRole("button", { name: "Rocket", exact: true })).toBeVisible();
  await helloOf(boxB).getByRole("button", { name: "Reply to this message" }).focus();
  await expect(boxB.getByRole("button", { name: "Rocket", exact: true })).toBeHidden();

  // A deletes a message of A's: the confirm starts on Cancel, and focus goes back to the message's Delete action
  // after Cancel, and to the message after Delete. B sees it deleted too.
  await composerA.fill("Wrong window, sorry.");
  await composerA.press("Enter");
  const wrongOf = (frame: FrameLocator) =>
    frame.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: "Wrong window, sorry." });
  await expect(wrongOf(boxB)).toBeVisible();
  const deleteAction = wrongOf(boxA).getByRole("button", { name: "Delete this message" });
  await deleteAction.click();
  await expect(boxA.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await boxA.getByRole("button", { name: "Cancel", exact: true }).press("Enter");
  await expect(deleteAction).toBeFocused();
  await deleteAction.click();
  await boxA
    .getByRole("group", { name: /^Delete this message for both/ })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  const deletedOf = (frame: FrameLocator) =>
    frame.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: "Message deleted" });
  await expect(deletedOf(boxA)).toBeFocused();
  await expect(deletedOf(boxB)).toBeVisible();
  await expect(boxB.getByRole("list", { name: "Messages" })).not.toContainText("Wrong window, sorry.");

  // Past 4,000 characters the composer says so and will not send, rather than cut the message.
  await composerA.fill("x".repeat(4001));
  await expect(boxA.getByText("4,001 of 4,000 characters. Shorten it to send.")).toBeVisible();
  await expect(boxA.getByRole("button", { name: "Send" })).toBeDisabled();
  await composerA.fill("");

  // A attaches a photo and a PDF; B sees the photo inline from a decrypted blob: URL, with its name as alt text, and
  // the PDF as a download. Both themes pass axe with them on screen; afterEach checks no Matrix call was refused.
  const photo = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  await boxA.getByRole("button", { name: "Attach a file" }).focus();
  const [chooser] = await Promise.all([
    a.page.waitForEvent("filechooser"),
    boxA.getByRole("button", { name: "Attach a file" }).press("Enter"),
  ]);
  await chooser.setFiles([
    { name: "beach.png", mimeType: "image/png", buffer: photo },
    { name: "plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") },
  ]);
  const inline = boxB.getByRole("img", { name: "beach.png" });
  await expect(inline).toBeVisible({ timeout: 30_000 });
  await expect(inline).toHaveAttribute("src", /^blob:https:\/\/local\.unset\.cc\//u);
  await expect(boxB.getByRole("button", { name: /^plan\.pdf.*download$/u })).toBeVisible();
  await expect(boxA.getByRole("img", { name: "beach.png" })).toBeVisible();
  await shot(b.page, "3-b-photo-and-file");
  await noViolations(b.page, "unset.sh with a photo and a file in the box");

  // B closes the box; A writes again; B's chat icon on unset.sh says a chat has news.
  await boxB.getByRole("button", { name: "Close conversation" }).click();
  await boxA.getByLabel("Message", { exact: true }).fill("Are you still there?");
  await boxA.getByRole("button", { name: "Send" }).click();
  await expect(b.page.getByRole("link", { name: "Messages, 1 with new messages" })).toBeVisible();
  await shot(b.page, "3-b-badge");
  await expect.poll(() => backedUp.length).toBeGreaterThan(0);
});

test("4. A's new browser with the same passkeys: one prompt unlocks and history shows", async () => {
  const before = await signCount(a);
  await forgetBrowser(a);
  await signIn(a);
  await a.page.goto(`${WEB}/home`);
  await openBox(a.page);
  const frame = box(a.page);
  await readyBox(a.page, "desktop");
  // The one conversation, with B; B never saved a name, so it reads "Unset member".
  await frame.getByRole("listitem").getByRole("button").first().click();
  await seeInHistory(frame, "Hello A, request accepted.");
  expect(await signCount(a)).toBe(before + 1);
  await shot(a.page, "4-a-unlocked-history");
});

test("5. A fresh browser unlocks with the recovery key instead", async () => {
  await forgetBrowser(a);
  await signIn(a);
  await a.page.goto(`${WEB}/home`);
  await openBox(a.page);
  const frame = box(a.page);
  await frame.getByRole("button", { name: "Unlock messages" }).click();
  await frame.getByRole("button", { name: "Use recovery key" }).click();
  // Without the chat passkey, the box asks for the unset.sh passkey step-up first; the page back from it opens the
  // menu again, whose Unlock messages opens the window with the key field.
  await frame.getByRole("button", { name: "Confirm it's you" }).click();
  const field = frame.getByLabel("Recovery key");
  await expect(field.or(frame.getByRole("button", { name: "Unlock messages" })).first()).toBeVisible();
  if (!(await field.isVisible())) await frame.getByRole("button", { name: "Unlock messages" }).click();
  await field.fill(a.recoveryKey ?? "");
  await shot(a.page, "5-a-recovery-key-typed");
  await frame.getByRole("button", { name: "Unlock messages" }).click();
  await frame.getByRole("button", { name: "Later" }).click();
  await expect(rowsOf(frame)).toBeVisible();
  // The one conversation, with B; B never saved a name, so it reads "Unset member".
  await frame.getByRole("listitem").getByRole("button").first().click();
  await seeInHistory(frame, "Hello B, nice to meet you.");
  await shot(a.page, "5-a-unlocked-history");
});

/** WCAG 2.2 AA, every rule axe tags for it, on `page` and its frames (the box included) in light and in dark. */
async function noViolations(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    // Colors ease between themes; axe reads contrast only once every transition has ended. A transition cancelled
    // midway (its element changed again) rejects `finished` with AbortError, and has ended too.
    for (const frame of page.frames())
      await frame.evaluate(async (t) => {
        document.documentElement.setAttribute("data-theme", t);
        await Promise.allSettled(document.getAnimations().map((a) => a.finished));
      }, theme);
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    const found = violations
      .flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" >> ")} ${n.failureSummary}`))
      // shortcut: the shell's account button shows the generated avatar's glyphs, random per DID, and
      // axe reads some of them as visible text that its name ("Account menu") lacks. Drop this once packages/avatar
      // (generated-avatar.svelte) draws its glyphs so axe no longer counts them as text.
      .filter((f) => !f.startsWith('label-content-name-mismatch: button[aria-labelledby="account-menu-name"] '));
    expect.soft(found, `${name}, ${theme}`).toEqual([]);
  }
}

test("7. axe: the shell with the box open, and the chat page in a tab, in both themes", async () => {
  await noViolations(a.page, "unset.sh with the box open on a chat");
  const tab = await a.context.newPage();
  await tab.goto(`${CHAT}/`);
  const unlock = tab.getByRole("button", { name: "Unlock with passkey" });
  const list = tab.getByRole("heading", { name: "Messages", level: 1 });
  await expect(unlock.or(list).first()).toBeVisible({ timeout: 15_000 });
  if (await unlock.isVisible()) {
    await noViolations(tab, "the chat tab, locked");
    await unlock.click();
    await expect(list).toBeVisible();
  }
  await noViolations(tab, "the chat tab, on its list");
  await tab.close();
});

test("8. Keyboard: Tab goes into the box, through the composer, and back out", async () => {
  const { page } = a;
  const frame = page.frames().find((f) => f.url().startsWith(CHAT));
  if (frame === undefined) throw new Error("the box is not open");
  // Send is disabled, so out of the Tab order, while the composer is empty.
  const composer = box(page).getByLabel("Message", { exact: true });
  await composer.fill("Tab past me");
  await page.getByRole("link", { name: /^Messages/ }).focus();
  const seen: string[] = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const inBox = await page.evaluate(() => document.activeElement?.tagName === "IFRAME");
    const where = inBox
      ? await frame.evaluate(() => {
          const e = document.activeElement;
          return `box:${e?.id || e?.textContent?.trim() || e?.tagName}`;
        })
      : "shell";
    seen.push(where);
    if (seen.includes("box:composer") && where === "shell") break;
  }
  expect(seen).toContain("box:composer");
  expect(seen.indexOf("box:Send")).toBeGreaterThan(seen.indexOf("box:composer"));
  expect(seen.at(-1)).toBe("shell");
  await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
  await shot(page, "8-a-keyboard-back-in-box");
  await composer.fill("");
});

test("10. The window: Figma's menu, minimised tab, drafts and delivery", async () => {
  const { page } = a;
  const frame = box(page);
  const composer = frame.getByLabel("Message", { exact: true });
  const icon = page.getByRole("link", { name: /^Messages/ });
  // The menu (desktop_recent): a row per conversation with its avatar, name, time and preview.
  if (!(await frame.getByRole("heading", { name: "Messages", level: 2, exact: true }).isVisible())) await icon.click();
  const row = frame.getByRole("listitem").getByRole("button").first();
  await expect(row).toContainText("Are you still there?");
  await framed(page, 1280);
  await page.screenshot({ path: `${FIGMA}desktop_recent.png` });
  await row.click();
  await expect(composer).toBeFocused();
  await framed(page, 360);
  await page.screenshot({ path: `${FIGMA}desktop_window.png` });
  // A draft outlasts minimising (desktop_minimized_draft) and the menu over the window (desktop_menu_with_draft).
  await composer.fill("I'll send it later today.");
  await frame.getByRole("button", { name: "Minimise conversation" }).click();
  await expect(frame.getByRole("button", { name: /· Draft/ })).toBeFocused();
  await framed(page, 288);
  await page.screenshot({ path: `${FIGMA}desktop_minimized_draft.png` });
  await frame.getByRole("button", { name: /· Draft/ }).click();
  await expect(composer).toHaveValue("I'll send it later today.");
  await icon.click();
  await expect(frame.getByRole("button", { name: "Close Messages menu" })).toBeVisible();
  await expect(composer).toHaveValue("I'll send it later today.");
  await framed(page, 1280);
  await page.screenshot({ path: `${FIGMA}desktop_menu_with_draft.png` });
  await noViolations(page, "unset.sh with the menu over a window");
  // Escape closes the menu and leaves the window and its draft.
  await page.keyboard.press("Escape");
  await expect(frame.getByRole("button", { name: "Close Messages menu" })).toBeHidden();
  await expect(composer).toHaveValue("I'll send it later today.");
  // Sending clears the composer at once; the message reads Sent once the server has it (desktop_sent).
  await frame.getByRole("button", { name: "Send" }).click();
  await expect(composer).toHaveValue("");
  await expect(frame.getByRole("list", { name: "Messages" })).toContainText("I'll send it later today.");
  await expect(frame.getByRole("list", { name: "Messages" }).getByText("Sent", { exact: true })).toBeVisible();
  await framed(page, 360);
  await page.screenshot({ path: `${FIGMA}desktop_sent.png` });
  // Minimised without a draft (desktop_minimized), then closed: focus goes back to the Messages icon.
  await frame.getByRole("button", { name: "Minimise conversation" }).click();
  await expect(frame.getByRole("button", { name: /Open conversation/ })).toBeVisible();
  await framed(page, 288);
  await page.screenshot({ path: `${FIGMA}desktop_minimized.png` });
  await frame.getByRole("button", { name: /Open conversation/ }).click();
  await frame.getByRole("button", { name: "Close conversation" }).click();
  await expect(page.locator('iframe[title="Messages"]')).toBeHidden();
  await expect(icon).toBeFocused();
});

test("11. A phone: the bottom bar opens Messages, the menu inset and the conversation full screen", async () => {
  const { page } = a;
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${WEB}/home`);
    const bar = page.getByRole("navigation", { name: "Sections" });
    await page.screenshot({ path: `${FIGMA}mobile_more.png` });
    await bar.getByRole("link", { name: /^Messages/ }).click();
    const frame = box(page);
    const row = frame.getByRole("listitem").getByRole("button").first();
    // The box signs in again on this fresh page load, its device kept: ready, or unlocked with the passkey.
    await readyBox(page);
    await expect(row).toBeVisible();
    await page.screenshot({ path: `${FIGMA}mobile_recent.png` });
    await noViolations(page, "a phone with the menu open");
    await row.click();
    await expect(frame.getByRole("button", { name: "Back to chats" })).toBeVisible();
    await expect(frame.getByRole("button", { name: "Minimise conversation" })).toBeHidden();
    // The shell sizes the frame once the box's layout message arrives.
    await expect.poll(() => page.locator(IFRAME).boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await page.screenshot({ path: `${FIGMA}mobile_conversation.png` });
    await noViolations(page, "a phone with a conversation open");
    await frame.getByRole("button", { name: "Back to chats" }).click();
    await expect(row).toBeVisible();
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
  }
});

test("13. The Messages icon opens only the menu, in place; a conversation opens only when clicked", async () => {
  const { page } = a;
  // Pressed as soon as the icon shows, before the page may have finished loading its script.
  await page.goto(`${WEB}/home`, { waitUntil: "commit" });
  await page.getByRole("link", { name: /^Messages/ }).click();
  const here = `${WEB}/home`;
  const frame = box(page);
  await readyBox(page);
  const window = frame.getByRole("button", { name: "Minimise conversation" });
  await expect(frame.getByRole("heading", { name: "Messages", level: 2, exact: true })).toBeVisible();
  await framed(page, 1280);
  expect(page.url()).toBe(here);
  await expect(window).toBeHidden();
  // Closed and opened again, still only the menu.
  await page.getByRole("link", { name: /^Messages/ }).click();
  await expect(page.locator(IFRAME)).toBeHidden();
  await page.getByRole("link", { name: /^Messages/ }).click();
  await expect(frame.getByRole("heading", { name: "Messages", level: 2, exact: true })).toBeVisible();
  await expect(window).toBeHidden();
  expect(page.url()).toBe(here);
  await frame.getByRole("listitem").getByRole("button").first().click();
  await expect(window).toBeVisible();
  expect(page.url()).toBe(here);
});

test("14. A second unset.sh tab says calmly that chat is open in the first; Use here moves it", async () => {
  const first = a.page;
  const calm = (page: Page) => box(page).getByRole("heading", { name: "Messages is open in another tab" });
  const second = await a.context.newPage();
  try {
    await second.goto(`${WEB}/home`);
    await openBox(second);
    await expect(calm(second)).toBeVisible();
    await shot(second, "14-second-tab");
    await box(second).getByRole("button", { name: "Use here" }).click();
    await expect(rowsOf(box(second))).toBeVisible();
    // The first tab's open conversation gives way to the same calm state, in its window.
    await expect(calm(first)).toBeVisible();
    await expect(box(first).getByRole("button", { name: "Use here" })).toBeVisible();
    await shot(first, "14-first-tab");
  } finally {
    await second.close();
  }
  await box(first).getByRole("button", { name: "Use here" }).click();
  await openBox(first);
  await readyBox(first);
});

test("6. Logging out of unset.sh with the box open ends the chat device", async () => {
  const { page } = a;
  const frame = box(page);
  await expect(frame.getByRole("listitem").first()).toBeVisible();
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
  // The next load is a fresh sign-in, and chat asks for the passkey again: this browser's chat device is gone.
  await signIn(a);
  await page.goto(`${WEB}/home`);
  await openBox(page);
  await expect(frame.getByRole("button", { name: "Unlock messages" })).toBeVisible();
  await shot(page, "6-a-after-sign-out");
});

test("9. A member whose page is only theirs, who never opened chat, can be sent a request", async ({ browser }) => {
  await openBrowser(browser, c);
  await signIn(c);
  await follow(c, b);
  await choosePrivacy(c, "Only me");
  await forgetBrowser(b);
  await signIn(b);
  await b.page.goto(`${WEB}/@${c.handle}`);
  await b.page.getByRole("link", { name: /^Message / }).click();
  await expect(b.page.locator(IFRAME)).toBeVisible();
  // The box is locked: its window shows the unlock at once, and then the link is answered with the request.
  const frame = box(b.page);
  await frame.getByRole("button", { name: "Unlock with passkey" }).click();
  const request = frame.getByRole("button", { name: "Send a request" });
  await expect(request).toBeVisible({ timeout: 15_000 });
  const created = b.page.waitForResponse((r) => r.url().endsWith("/_matrix/client/v3/createRoom"));
  await request.click();
  expect((await created).status()).toBe(200);
  await shot(b.page, "9-b-request-to-private-member");
});

test("12. Settings › Security: Remove closes its dialog and removes only the passkey it was opened for", async () => {
  const { page } = a;
  await page.goto(`${WEB}/settings/security`);
  const passkeys = page.getByRole("region", { name: "Passkeys and security keys" });
  const removeButtons = passkeys.getByRole("button", { name: /^Remove / });
  // A second device: the first already holds the account's passkey, so the server excludes it.
  await a.cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "usb",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.getByRole("button", { name: "Add a passkey or security key" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Passkey added." })).toBeVisible();
  await expect(removeButtons).toHaveCount(2);
  const dialog = page.getByRole("alertdialog");
  await removeButtons.first().click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Passkey removed." })).toBeVisible();
  await expect(removeButtons).toHaveCount(1);

  const chat = page.getByRole("region", { name: "Messages passkeys" });
  // Rows tell passkeys added the same day apart by the time.
  await expect(chat.getByRole("listitem").first()).toContainText(
    /Added \w{3} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M UTC/,
  );
  await chat
    .getByRole("button", { name: /^Remove the Messages passkey/ })
    .first()
    .click();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(dialog).toBeHidden();
  await expect(chat.getByRole("status")).toHaveText("Messages passkey removed.");
  await expect(removeButtons).toHaveCount(1);
});

// The rehearsal of the staging move starts from these tests (staging-move/move.ts).
export { a, addWebPasskey, b, box, c, follow, openBox, openBrowser, openChatWith, readyBox, seeInHistory, signIn, WEB };
