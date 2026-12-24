import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type HighlightedLine, LANGUAGES, languageOfFile, loadHighlighter } from "./highlighter.ts";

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

describe("highlight", () => {
  // Colouring stops by the clock: after the time it is given, and after 50 ms on one line. It stands still here, so what
  // a test sees does not depend on how busy the machine is.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const load = async (language: string) => {
    const highlighter = await loadHighlighter(language);
    if (highlighter === null) throw new Error(`no ${language}`);
    return highlighter;
  };
  const textOf = (line: HighlightedLine) =>
    typeof line === "string" ? line : line.map((token) => token.content).join("");

  test("colours each line, and carries a state from one line to the next", async () => {
    const highlighter = await load("typescript");
    const code = "const a = 1;\n/* one\ntwo */\n\nreturn;";
    const { lines } = highlighter.highlight(code, 500);
    expect(lines.map(textOf).join("\n")).toBe(code);
    const comment = lines[1]?.[0];
    const next = lines[2]?.[0];
    expect(typeof comment === "object" && typeof next === "object" && next.style === comment.style).toBe(true);
    expect(typeof lines[0] !== "string" && (lines[0]?.length ?? 0) > 1).toBe(true);
  });

  test("leaves a line too long to colour quickly plain, and colours the others", async () => {
    const highlighter = await load("bash");
    const long = "`".repeat(900);
    const { lines } = highlighter.highlight(["echo hi", ...Array<string>(11).fill(long), "echo hi"].join("\n"), 500);
    // As they came, and not as tokens: nothing looked at them.
    expect(lines.slice(1, 12)).toEqual(Array(11).fill(long));
    expect([typeof lines[0], typeof lines[12]]).toEqual(["object", "object"]);
  });

  test("stops colouring once its time is spent, and gives every line all the same", async () => {
    const highlighter = await load("typescript");
    let time = 0;
    const code = Array.from({ length: 10 }, (_, at) => `const a${at} = ${at};`).join("\n");
    // Each look at the clock is 10 ms later.
    const { lines, ms } = highlighter.highlight(code, 35, () => (time += 10));
    const coloured = lines.filter((line) => typeof line !== "string").length;
    expect(coloured).toBeGreaterThan(0);
    expect(coloured).toBeLessThan(5);
    expect(lines.map(textOf).join("\n")).toBe(code);
    expect(ms).toBeGreaterThanOrEqual(35);
    expect(highlighter.highlight(code, 0).lines).toEqual(code.split("\n"));
  });
});
