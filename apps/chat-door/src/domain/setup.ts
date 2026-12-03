// The setup claim (Undefined6799/unset ADR 0100): at most one browser at a time runs an account's "Save your recovery
// key" setup, so two browsers never each make a signing identity and a vault. A browser claims only through the device
// it holds, so the claim is always for its own account. A claim lasts two minutes, which the open setup page renews
// every 30 s and gives back when it goes (`pagehide`); a holder that never comes back blocks others only until then.
// Another browser of the account may take the claim over ("Set up here instead"): the key the first one shows was
// never written, and it claims again before the vault, which then refuses. A release with `saved` follows a written
// vault, so the door then tells the API the member's key is saved; a setup the page finds stopped half-way where no browser can finish it is told as `needs_attention`
// (apps/api POST /chat-door/setup). Either word only changes what unset.sh reminds the member of, so a failure to tell
// is not the page's problem.
import type { BrowserRow, Browsers } from "./browser.ts";

/** How long a claim holds without the page's 30-second renewal (apps/chat matrix/client.ts CLAIM_RENEW_MS). */
export const SETUP_CLAIM_S = 120;

export type SetupClaims = {
  /** Claims `row`'s account for `seconds`: its own claim is taken again, another browser's live one only by `takeOver`. */
  claim(row: BrowserRow, seconds: number, takeOver: boolean): Promise<"claimed" | "elsewhere">;
  /** Ends `row`'s claim; one it does not hold is left alone. */
  release(row: BrowserRow): Promise<void>;
};

/** What the API hears about a member's setup; ready is the API's own sum of a saved key and a chat passkey. */
export type SetupReport = "key_saved" | "needs_attention";
/** Tells the API (apps/api POST /chat-door/setup); true once it kept it. */
export type TellSetup = (row: BrowserRow, state: SetupReport) => Promise<boolean>;

type Ports = {
  readonly browsers: Pick<Browsers, "findDevice">;
  readonly claims: SetupClaims;
  readonly tellSetup: TellSetup;
};

export async function claimSetup(
  ports: Ports,
  browserHash: Uint8Array,
  deviceId: string,
  takeOver: boolean,
): Promise<"claimed" | "elsewhere" | "no_session"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  return row === null ? "no_session" : ports.claims.claim(row, SETUP_CLAIM_S, takeOver);
}

export async function releaseSetup(
  ports: Ports,
  browserHash: Uint8Array,
  deviceId: string,
  saved: boolean,
): Promise<"released" | "no_session"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  if (row === null) return "no_session";
  await ports.claims.release(row);
  if (saved) await ports.tellSetup(row, "key_saved");
  return "released";
}

export async function reportInterrupted(
  ports: Pick<Ports, "browsers" | "tellSetup">,
  browserHash: Uint8Array,
  deviceId: string,
): Promise<"reported" | "no_session"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  if (row === null) return "no_session";
  await ports.tellSetup(row, "needs_attention");
  return "reported";
}
