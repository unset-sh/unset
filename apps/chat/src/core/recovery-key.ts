// The recovery key's printed form on the page (old ADRs 0095 and 0100). The SDK makes and reads the key; here are only
// the check of its last characters before the vault is written, and the text the Download button saves, which is built
// in the browser and never sent anywhere.

/** How many of the key's last characters the person types back. */
export const CHECK_LENGTH = 4;
export const KEY_FILE_NAME = "unset-chat-recovery-key.txt";

const compact = (text: string) => text.replace(/\s+/g, "");

/** Whether `typed` is exactly the key's last CHECK_LENGTH characters, spaces left out. */
export function matchesEnd(typed: string, key: string): boolean {
  const answer = compact(typed);
  return answer.length === CHECK_LENGTH && compact(key).endsWith(answer);
}

export const keyFileText = (key: string): string =>
  [
    "Your recovery key for messages on unset.cc",
    "",
    key,
    "",
    "Keep it somewhere safe. A new browser needs your unset.sh sign-in, your passkey and this key to read your messages.",
    "",
  ].join("\n");
