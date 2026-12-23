import { expect, test } from "bun:test";
import { HELD } from "./held.ts";

const notice = await Bun.file(new URL("../../../../web/src/lib/legal/privacy.md", import.meta.url)).text();
const table = notice.slice(notice.indexOf("# How long we keep it"), notice.indexOf("# Your rights"));
const kept = new Set(
  table
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) => line.split("|")[2]?.trim()),
);

test("every section unset keeps names a retention the privacy notice lists", () => {
  for (const [section, label] of Object.entries(HELD)) {
    if (label.source === "unset") expect({ section, kept: kept.has(label.kept) }).toEqual({ section, kept: true });
  }
});
