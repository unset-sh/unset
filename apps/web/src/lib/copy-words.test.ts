// One word per concept: the old names for the Dashboard, a member's page and the account's site must not creep back into visible copy.
import { describe, expect, test } from "vitest";
import { ERROR_MESSAGES } from "./errors/messages.ts";
import { REASON_SCREENS } from "./notifications/reasons.ts";
import { steps } from "./setup/steps.ts";
import { commandsFor } from "./shell/commands.ts";
import { shellFor, SHELL_TEXT } from "./shell/nav.ts";
import { SETTINGS_GROUPS } from "./shell/settings.ts";
import { shortcutGroups } from "./shell/shortcuts.ts";

const OLD_WORDS = /\bHome\b|unset\.sh|\bprofile\b|\bPDS\b/i;
const SKIPPED = new Set(["brandName", "brandSuffix", "id", "href", "route", "icon", "keywords"]);

function texts(value: unknown, key = ""): string[] {
  if (SKIPPED.has(key)) return [];
  if (typeof value === "string") return [value];
  if (typeof value === "function") return texts((value as (word: string) => unknown)("x"), key);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([name, inner]) => texts(inner, name));
}

const saved = { legal: false, profile: false, passkey: false, chat: true };

describe("copy words", () => {
  test.each([
    ["shell text", SHELL_TEXT],
    ["tabs, create menu and panels", [shellFor(true, "https://chat.example")]],
    ["palette commands", commandsFor(true)],
    ["settings", SETTINGS_GROUPS],
    ["shortcuts", shortcutGroups("Ctrl", true)],
    ["setup steps", steps(saved)],
    ["error messages", ERROR_MESSAGES],
    ["notification reasons", REASON_SCREENS],
  ])("%s use none of the old words", (_name, copy) => {
    const found = texts(copy).filter((text) => OLD_WORDS.test(text));
    expect(found).toEqual([]);
  });
});
