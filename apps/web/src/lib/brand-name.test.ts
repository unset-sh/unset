// The product's name is written "unset" wherever a member reads it. Comments are skipped, since they may use
// "Unset" for a setting that is not set.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const src = join(import.meta.dirname, "..");

function visibleText(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const capitalised = (source: string) =>
  visibleText(source)
    .split("\n")
    .filter((line) => /\bUnset\b/.test(line));

test("no_capitalised_brand_name_in_visible_text", () => {
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.(svelte|ts|md|html)$/.test(file) && !/\.test\.ts$/.test(file),
  );
  expect(files.length).toBeGreaterThan(0);
  const offenders = files.flatMap((file) =>
    capitalised(readFileSync(join(src, file), "utf8")).map((line) => `${file}: ${line.trim()}`),
  );
  expect(offenders).toEqual([]);
});

test("a_capitalised_brand_name_is_found_in_text_and_not_in_a_comment", () => {
  expect(capitalised("<p>Welcome to Unset</p>\n<!-- Unset -->\n// Unset by default\n/* Unset */")).toEqual([
    "<p>Welcome to Unset</p>",
  ]);
});
