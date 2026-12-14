// Each persona's secrets: their sign-in, the Messages recovery key and the passkeys each of their devices made. Only the runner
// reads them; the model never sees one (tools.ts fills the recovery key the way a password manager would).
import { join } from "node:path";
import { readJson, writeJson } from "./files.ts";
import type { DeviceKind } from "./persona.ts";

/** Chromium virtual authenticator credentials (WebAuthn.getCredentials), private keys included. */
export type Passkeys = readonly Readonly<Record<string, unknown>>[];

export type Secrets = {
  readonly handle: string;
  readonly password: string;
  readonly recoveryKey?: string;
  /** The passkeys each device holds; a phone's passkeys stay on the phone. */
  readonly passkeys?: Readonly<Partial<Record<DeviceKind, Passkeys>>>;
};

const pathOf = (stateDir: string, id: string) => join(stateDir, "secrets", `${id}.json`);

export const loadSecrets = (stateDir: string, id: string) => readJson<Secrets>(pathOf(stateDir, id));
export const saveSecrets = (stateDir: string, id: string, secrets: Secrets) =>
  writeJson(pathOf(stateDir, id), secrets, 0o600);
