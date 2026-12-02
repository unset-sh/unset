// The setup claim (Undefined6799/unset ADR 0100): at most one browser at a time runs an account's "Save your recovery
// key" setup, so two browsers never each make a signing identity and a vault. A browser claims only through the device
// it holds, so the claim is always for its own account. A claim lasts long enough for a person to save their key; the
// holder claims again before the last step and releases when done, and a holder that never comes back blocks others
// only until its time has passed.
import type { BrowserRow, Browsers } from "./browser.ts";

/** How long a claim holds: the page's own calls take seconds; the rest is the person saving their key. */
export const SETUP_CLAIM_S = 900;

export type SetupClaims = {
  /** Claims `row`'s account for `seconds`: its own claim is taken again, another browser's live one is not. */
  claim(row: BrowserRow, seconds: number): Promise<"claimed" | "elsewhere">;
  /** Ends `row`'s claim; one it does not hold is left alone. */
  release(row: BrowserRow): Promise<void>;
};

type Ports = { readonly browsers: Pick<Browsers, "findDevice">; readonly claims: SetupClaims };

export async function claimSetup(
  ports: Ports,
  browserHash: Uint8Array,
  deviceId: string,
): Promise<"claimed" | "elsewhere" | "no_session"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  return row === null ? "no_session" : ports.claims.claim(row, SETUP_CLAIM_S);
}

export async function releaseSetup(
  ports: Ports,
  browserHash: Uint8Array,
  deviceId: string,
): Promise<"released" | "no_session"> {
  const row = await ports.browsers.findDevice(browserHash, deviceId);
  if (row === null) return "no_session";
  await ports.claims.release(row);
  return "released";
}
