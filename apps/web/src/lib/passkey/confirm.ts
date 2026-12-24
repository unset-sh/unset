// The browser's half of the passkey step (lib/server/passkey-check.ts): `?/passkeyOptions` gives WebAuthn's request
// options, the browser's own JSON methods turn them into `navigator.credentials.get` and its answer back into JSON, so
// no WebAuthn package is needed, and `?/passkeyCheck` gives it to the API.
import { asOpened } from "#lib/shell/opened-for.ts";
import { deserialize } from "$app/forms";

export const PASSKEY_TEXT = {
  unsupported: "Confirming with a passkey needs JavaScript and a browser that supports passkeys.",
  cancelled: "Your passkey was not used. Try again when you're ready, or use another passkey or security key.",
  failed: "Your passkey could not be checked right now. Try again.",
} as const;

/** Whether this browser has WebAuthn's JSON methods. */
export const passkeysSupported = (): boolean =>
  typeof PublicKeyCredential === "function" && "parseRequestOptionsFromJSON" in PublicKeyCredential;

async function post(action: string, fields: Record<string, string> = {}) {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const response = await fetch(asOpened(`?/${action}`), {
    method: "POST",
    body,
    headers: { "x-sveltekit-action": "true" },
  });
  return deserialize(await response.text());
}

/** The text a failed action carries, or the generic failure. */
const textOf = (result: Awaited<ReturnType<typeof post>>): string => {
  const error = result.type === "failure" ? result.data?.["error"] : undefined;
  return typeof error === "string" ? error : PASSKEY_TEXT.failed;
};

/** What a confirmation is for, where one made for something else does not do (lib/server/passkey-check.ts). */
export type ConfirmFor = {
  /** The chat hop value it is for (/chat/confirm). */
  readonly chatReset?: string | null;
  readonly purpose?: "account_deletion" | null;
};
const fieldsOf = ({ chatReset = null, purpose = null }: ConfirmFor): Record<string, string> => ({
  ...(chatReset === null ? {} : { chatReset }),
  ...(purpose === null ? {} : { purpose }),
});

/** Asks for one of the member's passkeys. Null once this session is stepped up, otherwise the text to show. */
export async function confirmPasskey(made: ConfirmFor = {}): Promise<string | null> {
  if (!passkeysSupported()) return PASSKEY_TEXT.unsupported;
  try {
    const started = await post("passkeyOptions");
    const options = started.type === "success" ? started.data?.["options"] : undefined;
    if (options === undefined) return textOf(started);
    let credential: Credential | null;
    try {
      credential = await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options as PublicKeyCredentialRequestOptionsJSON),
      });
    } catch {
      return PASSKEY_TEXT.cancelled;
    }
    if (!(credential instanceof PublicKeyCredential)) return PASSKEY_TEXT.cancelled;
    const response = JSON.stringify(credential.toJSON());
    const checked = await post("passkeyCheck", { response, ...fieldsOf(made) });
    return checked.type === "success" ? null : textOf(checked);
  } catch {
    return PASSKEY_TEXT.failed;
  }
}

/** The member's ways to confirm, as the page's load reads them (lib/server/passkey-check.ts `confirmMethods`). */
export type ConfirmMethods = {
  readonly passkeys: number;
  readonly authenticator: boolean;
  readonly backupCodes: number;
  readonly email: string | null;
};
/**
 * Which ways an action takes: any the member has; `strong`, any but a code by email; or a passkey alone.
 */
export type Accepts = "any" | "strong" | "passkey";
/** What a refused form's answer asks for (lib/server/confirm-methods.ts `stepUpFor`). */
export const acceptsOf = (data: Record<string, unknown> | undefined): Accepts =>
  data?.["strong"] === true ? "strong" : "any";
export type CodeMethod = "authenticator" | "email" | "backup";

/** Emails a code to the member's proven address (`?/confirmCodeSend`). Null once sent; otherwise the text to show. */
export async function sendConfirmCode(): Promise<string | null> {
  try {
    const sent = await post("confirmCodeSend");
    return sent.type === "success" ? null : textOf(sent);
  } catch {
    return PASSKEY_TEXT.failed;
  }
}

/** Confirms with a code (`?/codeCheck`). Null once this session is stepped up; otherwise the text to show. */
export async function confirmCode(method: CodeMethod, code: string, made: ConfirmFor = {}) {
  try {
    const checked = await post("codeCheck", { method, code, ...fieldsOf(made) });
    return checked.type === "success" ? null : textOf(checked);
  } catch {
    return PASSKEY_TEXT.failed;
  }
}
