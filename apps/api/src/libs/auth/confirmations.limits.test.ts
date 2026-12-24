// The table of counts in docs/domains.md "Ways to confirm" is what the code counts and what web says.
import { expect, test } from "bun:test";
import { CODE_LIMITS } from "./confirmations.ts";

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();
const SECONDS: Readonly<Record<string, number>> = { second: 1, minute: 60, day: 86_400 };
/** The reason each count is refused with, which web gives its words by. */
const REASONS: Readonly<Record<keyof typeof CODE_LIMITS, string>> = {
  wrongInARow: "locked",
  wrongInSession: "locked",
  wrongOfMember: "locked",
  mailedCodeTries: "code_expired",
  mailed: "too_soon",
  confirmCodesOfSession: "daily_limit",
  confirmCodesToAddress: "daily_limit",
  setupCodesToAddress: "daily_limit",
  authenticatorCode: "code_refused",
};

test("the documented counts, times and words are the code's and web's", async () => {
  const docs = await read("../../../docs/domains.md");
  const words = await read("../../../../web/src/lib/errors/messages.ts");
  const said = (reason: string) => new RegExp(`"security\\.${reason}":\\s*"([^"]+)"`).exec(words)?.[1];
  const documented: unknown[] = [];
  for (const line of docs.split("\n")) {
    const [, name, , , most, time = "", sees] = line.split("|").map((cell) => cell.trim());
    const key = /^`(\w+)`$/.exec(name ?? "")?.[1];
    const [, count, unit = ""] = /^(\d+) (second|minute|day)s?$/.exec(time) ?? [];
    if (key === undefined || count === undefined) continue;
    documented.push([key, { most: Number(most), forS: Number(count) * (SECONDS[unit] ?? Number.NaN), sees }]);
  }
  const kept = Object.entries(CODE_LIMITS).map(([name, limit]) => [
    name,
    { ...limit, sees: `"${said(REASONS[name as keyof typeof CODE_LIMITS])}"` },
  ]);
  expect(documented).toEqual(kept);
});
