// The private chat in a real browser, end to end: two members sign in on unset.sh through their PDS, set chat up in
// the box framed from unset.cc, message each other, and come back in new browsers. Runs against
// deploy/environments/chatbrowser (its up.sh), with a virtual WebAuthn authenticator per member that has PRF, so the
// passkeys the app asks for are real WebAuthn ceremonies. Screenshots go to .agents/artifacts/private-chat/browser/.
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

type Credential = Record<string, unknown>;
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

async function openBrowser(
  browser: Browser,
  member: Pick<Member, "handle" | "password">,
  credentials: Credential[] = [],
) {
  const context = await browser.newContext();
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
}

/** Settings › Security: the member's first unset.sh passkey, within ten minutes of signing in. */
async function addWebPasskey(member: Member) {
  const { page } = member;
  await page.goto(`${WEB}/settings/security`);
  await page.getByRole("button", { name: "Add a passkey or security key" }).click();
  await expect(page.getByRole("button", { name: "Remove" })).toBeVisible();
}

const box = (page: Page): FrameLocator => page.frameLocator('iframe[title="Messages, from unset.cc"]');

async function openBox(page: Page) {
  await page.getByRole("link", { name: /^Messages/ }).click();
  await expect(page.locator('iframe[title="Messages, from unset.cc"]')).toBeVisible();
}

/** Chat's first setup in the box: the unset.sh passkey in the frame, the recovery key, then a chat passkey. */
async function setUpChat(member: Member, name: string) {
  const { page } = member;
  await page.goto(`${WEB}/home`);
  await openBox(page);
  const frame = box(page);
  await expect(frame.getByRole("button", { name: "Confirm with a passkey" })).toBeVisible();
  await frame.getByRole("button", { name: "Confirm with a passkey" }).click();
  const key = frame.getByLabel("Your recovery key");
  await expect(key).toBeVisible();
  member.recoveryKey = await key.inputValue();
  expect(member.recoveryKey.length).toBeGreaterThan(20);
  await shot(page, `${name}-recovery-key`);
  await frame.getByRole("button", { name: "I have saved my key" }).click();
  await frame.getByLabel(/Last \d+ characters of your key/).fill(member.recoveryKey.replaceAll(" ", "").slice(-4));
  await frame.getByRole("button", { name: "Continue" }).click();
  await frame.getByRole("button", { name: "Add a passkey" }).click();
  await expect(frame.getByText("Your passkey is added. Next time it opens your messages here.")).toBeVisible();
  await shot(page, `${name}-chat-passkey-added`);
  await frame.getByRole("button", { name: "Continue" }).click();
  await expect(frame.getByRole("heading", { name: "Messages", level: 1 })).toBeVisible();
}

test.describe.configure({ mode: "serial" });

const a = { handle: env("MEMBER_1_HANDLE"), password: env("MEMBER_1_PASSWORD") } as Member;
const b = { handle: env("MEMBER_2_HANDLE"), password: env("MEMBER_2_PASSWORD") } as Member;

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
 * The same member in a browser that keeps nothing: cookies and every site's storage cleared (the box's storage is
 * partitioned under unset.sh, so its key is cleared too), the page reloaded, the authenticator kept. Not a new context
 * with the credentials copied in: Chromium's virtual authenticator (1248) answers no PRF for a credential added with
 * WebAuthn.addCredential, so a copy cannot unlock, which is what the app then shows (locked, recovery key asked).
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
  (await credentialsOf(member)).reduce((sum, credential) => sum + Number(credential["signCount"] ?? 0), 0);

/** Settings › Profile: a display name, so the member has a public page (one with no record at all has none). */
async function saveName(member: Member, name: string) {
  await member.page.goto(`${WEB}/settings/profile`);
  await member.page.getByLabel("Display name").fill(name);
  await member.page.getByRole("button", { name: "Save" }).click();
  await expect(member.page.getByLabel("Display name")).toHaveValue(name);
}

/** Settings › Privacy: Everyone, chosen and saved. */
async function chooseEveryone(member: Member) {
  await member.page.goto(`${WEB}/settings/privacy`);
  await member.page.getByLabel("Everyone").check();
  await member.page.getByRole("button", { name: "Save" }).click();
  await expect(member.page.getByLabel("Everyone")).toBeChecked();
}

/**
 * Presses Message on the open profile until the box shows that chat. Around known defect 1 (the last test): on a fresh
 * page the first press signs the box in and lands on its list, so it is pressed again once the list shows.
 */
async function openChatWith(member: Member) {
  const message = member.page.getByRole("link", { name: "Message", exact: true });
  await message.click();
  const frame = box(member.page);
  await expect(
    frame
      .getByRole("heading", { name: "Messages", level: 1 })
      .or(frame.getByRole("button", { name: "Back" }))
      .first(),
  ).toBeVisible();
  if (await frame.getByRole("heading", { name: "Messages", level: 1 }).isVisible()) await message.click();
}

test("3. A messages B from B's profile; B accepts; they talk; the badge on unset.sh counts", async () => {
  // A's browser backs up the conversation's keys a few seconds after the fact (matrix-js-sdk batches them); a new
  // browser reads history only from that backup, so the test waits for A's upload before scenario 4 forgets A.
  const backedUp: number[] = [];
  a.context.on("response", (r) => {
    if (r.request().method() === "PUT" && r.url().includes("/room_keys/keys") && r.ok()) backedUp.push(Date.now());
  });
  await saveName(b, "Member B");
  // Around known defect 2 (the last test): B chooses who sees their page, so the API's contact lookup finds them.
  await chooseEveryone(b);
  await a.page.goto(`${WEB}/@${b.handle}`);
  await openChatWith(a);
  const boxA = box(a.page);
  const request = boxA.getByRole("button", { name: "Send a request" });
  await request.click();
  await shot(a.page, "3-a-request-sent");

  await b.page.goto(`${WEB}/home`);
  await openBox(b.page);
  const boxB = box(b.page);
  await boxB.getByRole("button", { name: /wants to message you/ }).click();
  await boxB.getByRole("button", { name: "Accept" }).click();
  await boxB.getByLabel("Message", { exact: true }).fill("Hello A, request accepted.");
  await boxB.getByRole("button", { name: "Send" }).click();
  await expect(boxA.getByRole("list", { name: "Messages" })).toContainText("Hello A, request accepted.");
  await boxA.getByLabel("Message", { exact: true }).fill("Hello B, nice to meet you.");
  await boxA.getByRole("button", { name: "Send" }).click();
  await expect(boxB.getByRole("list", { name: "Messages" })).toContainText("Hello B, nice to meet you.");
  await shot(b.page, "3-b-conversation");

  // B closes the box; A writes again; B's chat icon on unset.sh says a chat has news.
  await boxB.getByRole("button", { name: "Close" }).click();
  await boxA.getByLabel("Message", { exact: true }).fill("Are you still there?");
  await boxA.getByRole("button", { name: "Send" }).click();
  const sent = Date.now();
  await expect(b.page.getByRole("link", { name: "Messages, 1 with new messages" })).toBeVisible();
  await shot(b.page, "3-b-badge");
  await expect.poll(() => backedUp.some((at) => at > sent), { timeout: 30_000 }).toBe(true);
});

test("4. A's new browser with the same passkeys: one prompt unlocks and history shows", async () => {
  const before = await signCount(a);
  await forgetBrowser(a);
  await signIn(a);
  await a.page.goto(`${WEB}/home`);
  await openBox(a.page);
  const frame = box(a.page);
  await frame.getByRole("button", { name: "Use my passkey" }).click();
  await frame
    .getByRole("button", { name: /Hello|B|tester-02/ })
    .first()
    .click();
  await expect(frame.getByRole("list", { name: "Messages" })).toContainText("Hello A, request accepted.");
  expect(await signCount(a)).toBe(before + 1);
  await shot(a.page, "4-a-unlocked-history");
});

test("5. A fresh browser unlocks with the recovery key instead", async () => {
  await forgetBrowser(a);
  await signIn(a);
  await a.page.goto(`${WEB}/home`);
  await openBox(a.page);
  const frame = box(a.page);
  await frame.getByRole("button", { name: "Use my recovery key instead" }).click();
  // Without the chat passkey, the box asks for the unset.sh passkey step-up first.
  await frame.getByRole("button", { name: "Confirm with a passkey" }).click();
  await frame.getByLabel("Recovery key").fill(a.recoveryKey ?? "");
  await shot(a.page, "5-a-recovery-key-typed");
  await frame.getByRole("button", { name: "Unlock" }).click();
  await frame.getByRole("button", { name: "Not now" }).click();
  await frame
    .getByRole("button", { name: /Hello|B|tester-02/ })
    .first()
    .click();
  await expect(frame.getByRole("list", { name: "Messages" })).toContainText("Hello B, nice to meet you.");
  await shot(a.page, "5-a-unlocked-history");
});

test("8. Keyboard: Tab goes into the box, through the composer, and back out", async () => {
  const { page } = a;
  const frame = page.frames().find((f) => f.url().startsWith(CHAT));
  if (frame === undefined) throw new Error("the box is not open");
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
});

test("6. Logging out of unset.sh with the box open ends the chat device", async () => {
  const { page } = a;
  const frame = box(page);
  await expect(frame.getByRole("list", { name: "Messages" })).toBeVisible();
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
  // The next load is a fresh sign-in, and chat asks for the passkey again: this browser's chat device is gone.
  await signIn(a);
  await page.goto(`${WEB}/home`);
  await openBox(page);
  await expect(frame.getByRole("button", { name: "Use my passkey" })).toBeVisible();
  await shot(page, "6-a-after-sign-out");
});

test("known defects, checked last so the scenarios above still run", async () => {
  // 1. A Message press on a fresh page opens the box on its list, not the chat: the box signs in through web's hop and
  //    the asked chat is lost (apps/web/src/lib/components/shell/chat-dock.svelte loaded() clears `asked` on the first
  //    load; apps/chat/src/boot.ts open() keeps it only in the page the hop then leaves).
  await forgetBrowser(b);
  await signIn(b);
  await saveName(a, "Member A");
  await b.page.goto(`${WEB}/@${a.handle}`);
  await b.page.getByRole("link", { name: "Message", exact: true }).click();
  const frame = box(b.page);
  await frame.getByRole("button", { name: "Use my passkey" }).click();
  const chatOpen = frame.getByRole("button", { name: "Back" });
  const refused = frame.getByText("This member cannot be messaged.");
  await expect
    .soft(chatOpen.or(refused), "defect 1: the first Message press opens the chat")
    .toBeVisible({ timeout: 15_000 });
  await shot(b.page, "defect-1-first-message-press");
  // 2. A member who never chose who sees their page (A here) has no viewer tuples, so the contact lookup the Message
  //    button needs refuses them as "cannot be messaged" (apps/api/src/modules/chat/index.ts readable(), against
  //    domains/profile/operations.ts, which records the tuples only when a level is chosen).
  if (!(await chatOpen.or(refused).isVisible()))
    await b.page.getByRole("link", { name: "Message", exact: true }).click();
  await expect(chatOpen.or(refused)).toBeVisible();
  await shot(b.page, "defect-2-cannot-be-messaged");
  await expect.soft(refused, "defect 2: a member who never chose a page audience can be messaged").toBeHidden();
});
