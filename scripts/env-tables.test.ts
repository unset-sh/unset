import { describe, expect, test } from "bun:test";
import { declarations, defineConfig, int, list, optionalSecretFile, str } from "@unset-sh/server-kit";
import { renderPage, renderTable } from "./env-tables.ts";

const schema = defineConfig({
  NAME: str(),
  PORT: int({ min: 1, max: 9, default: 3 }),
  HOSTS: list(str(), { default: [] }),
  KEY: optionalSecretFile({ minBytes: 8 }),
});

describe("renderTable", () => {
  test("marks required, shows defaults and names a secret by its file variable", () => {
    expect(renderTable(declarations(schema)).split("\n")).toEqual([
      "| Variable | Required | Default | Accepts |",
      "| --- | --- | --- | --- |",
      "| `HOSTS` | no | empty | comma-separated str |",
      "| `KEY_FILE` | no | none | at least 8 bytes |",
      "| `NAME` | yes | none |  |",
      "| `PORT` | no | `3` | 1 to 9 |",
    ]);
  });
});

describe("renderPage", () => {
  test("titles each section only when an app has several", () => {
    expect(renderPage("one", [{ title: "A", rows: declarations(schema) }])).not.toContain("## A");
    const page = renderPage("two", [
      { title: "A", rows: declarations(schema) },
      { title: "B", rows: declarations(schema) },
    ]);
    expect(page).toContain("## A");
    expect(page).toContain("## B");
  });
});
