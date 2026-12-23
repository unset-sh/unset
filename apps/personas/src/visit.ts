// One visit: the browser on the persona's phone or computer, open on unset while their Grok Bot looks and acts through
// the MCP tools. Sign-in is scripted, the recovery key is filled from the vault, and errors the page reports become bug
// reports. Closing it keeps that device's cookies, storage and passkeys for the next visit.
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, CDPSession, Frame, Page } from "@playwright/test";
import { fence, isOn } from "./guard.ts";
import { placeOf } from "./memory.ts";
import { observe } from "./observe.ts";
import type { DeviceKind, Persona } from "./persona.ts";
import { ensurePictures } from "./pictures.ts";
import { recordBug, screenshotPath } from "./reports.ts";
import { settleSignIn } from "./sign-in.ts";
import { act, type Args } from "./tools.ts";
import { type Passkeys, type Secrets, saveSecrets } from "./vault.ts";

export type VisitDeps = {
  readonly browser: Browser;
  readonly origins: { readonly web: URL; readonly pds: URL; readonly chat: URL };
  readonly allowed: readonly string[];
  readonly stateDir: string;
  readonly now: () => Date;
  readonly log: (event: "visit.blocked_host" | "visit.page_error", job: string) => void;
};

export type Bug = { readonly title: string; readonly whatHappened: string; readonly expected: string };

export type Visit = {
  readonly device: DeviceKind;
  readonly steps: readonly string[];
  /** Pages visited, as `placeOf` names them. */
  readonly places: ReadonlySet<string>;
  /** The path of the page in front of the persona. */
  path(): string;
  /** What the persona sees now. */
  look(): Promise<string>;
  /** The screen as a picture, or why there is none. */
  see(): Promise<{ readonly picture: Buffer; readonly width: number; readonly height: number } | string>;
  /** Runs one browser action and says how it went. */
  act(name: string, args: Args): Promise<string>;
  noteBug(bug: Bug): Promise<void>;
  close(): Promise<void>;
};

const MAX_PAGE_BUGS = 3;
/** What Chromium logs for a request the fence aborted: the fence's doing, not the page's. */
const BLOCKED = "net::ERR_BLOCKED_BY_CLIENT";

/** Each device keeps its own cookies and storage, so signing in on one does not sign in the other. */
const browserState = (stateDir: string, persona: Persona, kind: DeviceKind) =>
  join(stateDir, "browser", `${persona.id}-${kind}.json`);

async function openContext(deps: VisitDeps, persona: Persona, kind: DeviceKind): Promise<BrowserContext> {
  const device = persona.devices[kind];
  const scale = device.zoom / 100;
  const state = browserState(deps.stateDir, persona, kind);
  const saved = await access(state).then(
    () => true,
    () => false,
  );
  return deps.browser.newContext({
    viewport: { width: Math.round(device.viewport.width / scale), height: Math.round(device.viewport.height / scale) },
    deviceScaleFactor: scale,
    isMobile: device.mobile,
    hasTouch: device.mobile,
    colorScheme: device.colorScheme,
    locale: persona.locale,
    timezoneId: persona.timeZone,
    ...(saved ? { storageState: state } : {}),
  });
}

/** A virtual passkey device, holding the passkeys this device made on earlier visits. */
async function authenticator(page: Page, saved: Passkeys): Promise<{ cdp: CDPSession; id: string }> {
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
  for (const credential of saved)
    await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: credential as never });
  return { cdp, id: authenticatorId };
}

const brief = (name: string, args: Args) =>
  `${name}(${Object.entries(args)
    .filter(([key]) => key !== "inMessages")
    .map(([key, value]) => `${key}=${JSON.stringify(value).slice(0, 80)}`)
    .join(", ")})`;

/** Pages that may show a secret get no screenshot: the recovery key is also drawn as plain text beside its field. */
const SECRET_FIELD = /recovery key|password/i;
/** How long a click or key press has to open a new tab before its answer is read from the same one. */
const NEW_TAB_GRACE = 500;

type Tab = { readonly page: Page; readonly passkeys: { readonly cdp: CDPSession; readonly id: string } };

export async function openVisit(persona: Persona, secrets: Secrets, kind: DeviceKind, deps: VisitDeps): Promise<Visit> {
  const device = persona.devices[kind];
  const pictures = await ensurePictures(deps.browser, deps.stateDir, persona);
  const context = await openContext(deps, persona, kind);
  await fence(context, deps.allowed, () => deps.log("visit.blocked_host", persona.id));
  let known: Passkeys = secrets.passkeys?.[kind] ?? [];
  let recoveryKey = secrets.recoveryKey ?? null;
  const errors: string[] = [];
  const reported = new Set<string>();
  const steps: string[] = [];
  const places = new Set<string>();
  const tabs: Tab[] = [];
  let opening: Promise<void> = Promise.resolve();
  const onError = (message: string) => {
    errors.push(message.slice(0, 300));
    deps.log("visit.page_error", persona.id);
  };
  const current = (): Tab => {
    const tab = tabs.at(-1);
    if (tab === undefined) throw new Error("visit has no open tab");
    return tab;
  };
  const syncPasskeys = async () => {
    const tab = tabs.at(-1);
    if (tab === undefined) return;
    const { credentials } = await tab.passkeys.cdp
      .send("WebAuthn.getCredentials", { authenticatorId: tab.passkeys.id })
      .catch(() => ({ credentials: known }));
    known = credentials as Passkeys;
  };
  const adopt = async (page: Page) => {
    await syncPasskeys();
    page.on("pageerror", (error) => onError(`${error.name}: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().includes(BLOCKED)) onError(message.text());
    });
    page.on("close", () => {
      const index = tabs.findIndex((tab) => tab.page === page);
      if (index >= 0) tabs.splice(index, 1);
    });
    tabs.push({ page, passkeys: await authenticator(page, known) });
  };
  context.on("page", (page) => {
    opening = opening.then(() => adopt(page));
  });
  const ready = async () => {
    await opening;
    if (tabs.length === 0) {
      await context.newPage();
      await opening;
    }
    return current().page;
  };

  const messages = (): Frame | null => {
    const page = current().page;
    return page.frames().find((frame) => frame !== page.mainFrame() && isOn(frame, deps.origins.chat)) ?? null;
  };
  const showsSecret = async (page: Page) => {
    for (const frame of page.frames())
      if (
        (await frame
          .getByLabel(SECRET_FIELD)
          .count()
          .catch(() => 1)) > 0
      )
        return true;
    return false;
  };
  const snap = async () => {
    const { page } = current();
    if (await showsSecret(page)) return null;
    const path = screenshotPath(deps.stateDir, persona.id, deps.now());
    return page.screenshot({ path }).then(
      () => path,
      () => null,
    );
  };
  const bugAt = async (source: "persona" | "page", bug: Bug) =>
    recordBug(deps.stateDir, {
      at: deps.now().toISOString(),
      persona: persona.id,
      source,
      path: new URL(current().page.url()).pathname,
      title: bug.title,
      whatHappened: bug.whatHappened,
      expected: bug.expected,
      steps: [...steps],
      screenshot: await snap(),
    });
  const captureKey = async () => {
    for (const frame of [current().page.mainFrame(), messages()]) {
      // Only the Messages site shows a new key; a field of that name anywhere else is not one.
      if (frame === null || !isOn(frame, deps.origins.chat)) continue;
      const field = frame.getByLabel("Recovery key", { exact: true }).first();
      const value = await field.inputValue({ timeout: 500 }).catch(() => "");
      if (value.length >= 20 && value !== recoveryKey && (await field.isEditable().catch(() => true)) === false)
        recoveryKey = value;
    }
  };

  try {
    await context.newPage();
    await (await ready()).goto(new URL("/home", deps.origins.web).href);
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }

  return {
    device: kind,
    steps,
    places,
    path: () => placeOf(new URL(current().page.url()).pathname),
    async look() {
      let page = await ready();
      while (await settleSignIn(page, deps.origins, secrets)) {
        await page.waitForLoadState().catch(() => {});
        page = await ready();
      }
      await captureKey();
      if (isOn(page.mainFrame(), deps.origins.web)) places.add(placeOf(new URL(page.url()).pathname));
      for (const error of errors.splice(0)) {
        if (reported.has(error) || reported.size >= MAX_PAGE_BUGS) continue;
        reported.add(error);
        await bugAt("page", { title: `Page error: ${error.slice(0, 80)}`, whatHappened: error, expected: "No error." });
      }
      return observe(page, device.input, messages(), [...reported]);
    },
    async see() {
      if (device.input === "keyboard") return "You do not look at the screen; read it with look.";
      const page = await ready();
      if (await showsSecret(page))
        return "The screen shows a password or recovery key, so there is no picture of it. Use look.";
      const size = page.viewportSize() ?? { width: 0, height: 0 };
      const picture = await page.screenshot({ type: "jpeg", quality: 70, scale: "css" });
      return { picture, width: size.width, height: size.height };
    },
    async act(name, args) {
      const page = await ready();
      const opened =
        name === "click" || name === "press"
          ? context.waitForEvent("page", { timeout: NEW_TAB_GRACE }).catch(() => null)
          : null;
      const result = await act(
        {
          page,
          input: device.input,
          web: deps.origins.web,
          chat: deps.origins.chat,
          messages,
          recoveryKey: () => recoveryKey,
          picture: (picture) => pictures.get(picture.toLowerCase()) ?? null,
          touch: device.mobile,
        },
        name,
        args,
      );
      if (opened !== null && (await opened) !== null) {
        await ready();
        await current()
          .page.waitForLoadState()
          .catch(() => {});
      }
      await syncPasskeys();
      steps.push(`${steps.length + 1}. ${brief(name, args)} → ${result}`);
      return result;
    },
    async noteBug(bug) {
      steps.push(`${steps.length + 1}. noted a bug: ${bug.title}`);
      await bugAt("persona", bug);
    },
    async close() {
      await opening;
      await syncPasskeys();
      await saveSecrets(deps.stateDir, persona.id, {
        ...secrets,
        ...(recoveryKey === null ? {} : { recoveryKey }),
        passkeys: { ...secrets.passkeys, [kind]: known },
      });
      await context.storageState({ path: browserState(deps.stateDir, persona, kind), indexedDB: true }).catch(() => {});
      await context.close();
    },
  };
}
