import { describe, expect, test } from "vitest";
import { LANGUAGES, languageOfFile } from "./highlighter.ts";

describe("languageOfFile", () => {
  test("names the language a file's extension says, aliases included", () => {
    expect(languageOfFile("headline.css")).toBe("css");
    expect(languageOfFile("app.TS")).toBe("typescript");
    expect(languageOfFile("deploy.sh")).toBe("bash");
    expect(languageOfFile("Page.svelte")).toBe("svelte");
  });

  test("is null for a name without an extension it knows", () => {
    expect(languageOfFile(undefined)).toBeNull();
    expect(languageOfFile("Dockerfile")).toBeNull();
    expect(languageOfFile(".bashrc")).toBeNull();
    expect(languageOfFile("main.rs")).toBeNull();
    expect(languageOfFile("log.ansi")).toBeNull();
  });

  test("every language it names is one the highlighter lists", () => {
    for (const name of ["a.js", "a.md", "a.py", "a.yml", "a.json"]) {
      expect(LANGUAGES).toContain(languageOfFile(name));
    }
  });
});
