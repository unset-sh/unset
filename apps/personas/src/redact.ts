// What never reaches the model: values of password and recovery-key fields, and anything shaped like a recovery key.

const SECRET_FIELD = /^(\s*-\s*textbox\s+"[^"\n]*(?:password|recovery key|security key)[^"\n]*"[^:\n]*):\s*.+$/gimu;
const KEY_SHAPE = /\b(?:[A-Za-z0-9]{4}[ -]){5,}[A-Za-z0-9]{1,4}\b/gu;

export const redact = (text: string): string =>
  text.replace(SECRET_FIELD, "$1: [hidden]").replace(KEY_SHAPE, "[hidden key]");
