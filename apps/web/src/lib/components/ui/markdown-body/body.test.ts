// The text card reaches Crepe only through the markdown body. Reading the files is enough: this test does not mount
// the editor.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const ui = import.meta.dirname + "/..";
const read = (path: string) => readFileSync(join(ui, path), "utf8");

describe("markdown body", () => {
  test("the body is the contract and the editor folder is the only Crepe import", () => {
    const body = read("markdown-body/body.ts");
    expect(body).toContain("MarkdownBodyProps");
    expect(body).toContain("readonly unknown[]");
    expect(body).not.toContain("@milkdown");
    expect(body).not.toContain("Crepe");
    expect(body).not.toContain("defaultValue");
    expect(body).not.toContain("markdown-editor");

    const barrel = read("markdown-body/index.ts");
    expect(barrel).toContain("markdown-editor");
    expect(barrel).toContain("MarkdownBody");
    expect(barrel).not.toContain("@milkdown");

    const card = read("text-card/text-card.svelte");
    expect(card).toContain("markdown-body");
    expect(card).toContain("#lib/components/ui/card");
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
    const routes = join(ui, "..", "..", "..", "routes");
    const files = readdirSync(routes, { recursive: true, encoding: "utf8" }).filter((file) =>
      /\.(svelte|ts)$/.test(file),
    );
    for (const file of files) {
      const text = readFileSync(join(routes, file), "utf8");
      expect(text, file).not.toContain("markdown-editor");
      expect(text, file).not.toContain("@milkdown");
      const ownerPage = file.includes("(app)/me/@[actor=actor]/");
      const publicProfile = file.includes("(public)/@[actor=actor]/");
      if (!ownerPage && !publicProfile) expect(text, file).not.toContain("markdown-body");
      if (!ownerPage) expect(text, file).not.toContain("text-card");
    }
  });
});
