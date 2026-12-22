// The text card reaches Crepe only through the markdown body. Reading the files is enough: this test does not mount
// the editor.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const components = import.meta.dirname + "/..";
const read = (path: string) => readFileSync(join(components, path), "utf8");

/** What a route's file may not name: the editor nowhere, the text card and the markdown body only where they belong. */
function misplaced(file: string, text: string): string[] {
  const ownerPage = file.includes("(app)/me/@[actor=actor]/");
  const publicProfile = file.includes("(app)/@[actor=actor]/");
  const refused = ["markdown-editor", "@milkdown", ...(ownerPage ? [] : ["text-card"])].filter((name) =>
    text.includes(name),
  );
  // A legal page renders repository Markdown through the read-only legal document, never the editor.
  if (file.startsWith("legal/"))
    refused.push(
      ...(text.match(/markdown-body\/[\w-]+/g) ?? []).filter((used) => used !== "markdown-body/legal-document"),
    );
  else if (!ownerPage && !publicProfile && text.includes("markdown-body")) refused.push("markdown-body");
  return refused.map((name) => `${file}: ${name}`);
}

describe("markdown body", () => {
  test("the editor folder is the only Crepe import", () => {
    const barrel = read("markdown-body/index.ts");
    expect(barrel).toContain("markdown-editor");
    expect(barrel).toContain("MarkdownBody");
    expect(barrel).not.toContain("@milkdown");

    const card = read("text-card/text-card.svelte");
    expect(card).toContain("markdown-body");
    expect(card).toContain("@unset-sh/ui/components/ui/card");
    expect(card).toContain("images");
    expect(card).not.toContain("@milkdown");
    expect(card).not.toContain("markdown-editor");
    expect(read("text-card/index.ts")).not.toContain("@milkdown");
    expect(read("text-card/index.ts")).not.toContain("markdown-editor");

    const editor = read("markdown-editor/markdown-editor.svelte");
    expect(editor).toContain("listener.markdownUpdated");
    expect(editor).toContain("sync.fromEditor(markdown)");
    expect(editor).toContain("replaceAll");
    for (const feature of ["Latex", "ImageBlock", "AI", "TopBar"]) {
      expect(editor).toContain(`[Crepe.Feature.${feature}]: false`);
    }
    expect(editor).toContain("blob:");
    expect(editor).toContain("document parser refuses");
    expect(editor).not.toContain("onUpload");
    expect(editor).not.toContain("createObjectURL");
  });

  test("only the owner's page imports the text card, and no route imports Crepe", () => {
    const routes = join(components, "..", "..", "routes");
    const files = readdirSync(routes, { recursive: true, encoding: "utf8" }).filter((file) =>
      /\.(svelte|ts)$/.test(file),
    );
    expect(files).toContain("(app)/me/@[actor=actor]/+page.svelte");
    expect(files.flatMap((file) => misplaced(file, readFileSync(join(routes, file), "utf8")))).toEqual([]);
  });

  test("an import where it does not belong is found", () => {
    const everything =
      'import "markdown-editor"; import "@milkdown/crepe"; import "text-card"; import "markdown-body/x";';
    const found = (file: string) => misplaced(file, everything).map((each) => each.slice(file.length + 2));
    expect(found("(app)/search/+page.svelte")).toEqual(["markdown-editor", "@milkdown", "text-card", "markdown-body"]);
    expect(found("(app)/me/@[actor=actor]/+page.svelte")).toEqual(["markdown-editor", "@milkdown"]);
    expect(found("(app)/@[actor=actor]/+page.svelte")).toEqual(["markdown-editor", "@milkdown", "text-card"]);
    expect(found("legal/terms/+page.svelte")).toEqual(["markdown-editor", "@milkdown", "text-card", "markdown-body/x"]);
  });
});
