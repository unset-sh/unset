// What never reaches the model: values of password and recovery-key fields, anything shaped like a recovery key, and
// sign-in values in an address.

const SECRET_FIELD = /^(\s*-\s*textbox\s+"[^"\n]*(?:password|recovery key|security key)[^"\n]*"[^:\n]*):\s*.+$/gimu;
const KEY_SHAPE = /\b(?:[A-Za-z0-9]{4}[ -]){5,}[A-Za-z0-9]{1,4}\b/gu;

export const redact = (text: string): string =>
  text.replace(SECRET_FIELD, "$1: [hidden]").replace(KEY_SHAPE, "[hidden key]");

const SIGN_IN_QUERY = /code|state|token|key|secret|password|ticket|session|nonce|iss/i;

/** The path and query the persona sees in the address bar, without sign-in values a failed redirect left there. */
export function address(url: URL): string {
  const query = new URLSearchParams([...url.searchParams].filter(([name]) => !SIGN_IN_QUERY.test(name)));
  const search = query.toString();
  return search === "" ? url.pathname : `${url.pathname}?${search}`;
}
