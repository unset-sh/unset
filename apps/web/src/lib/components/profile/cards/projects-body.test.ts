// projects-body.svelte as the server renders it (svelte/server render(), Svelte 5.57.3): a project whose picture is a
// library image shows it first, above its title, as a picture tile (picture-placeholder.svelte); a project with no
// picture, or a draft one, has no tile, which brand's projects recipe (data-project > [data-picture]:first-child) expects.
// A picture is drawn only from the page owner's account (library-image.ts).
import { render } from "svelte/server";
import { describe, expect, test } from "vitest";
import type { ProjectsContent } from "#lib/card-board/content.ts";
import type { ItemEditor } from "./item-editor.ts";
import ProjectsBody from "./projects-body.svelte";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const CID = "bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm";
const content: ProjectsContent = {
  kind: "projects",
  items: [
    {
      title: "Footbridge",
      image: {
        image: { uri: `at://${DID}/sh.unset.embed.image/3jzfcijpj2z2i`, cid: CID },
        alt: "The footbridge at dawn",
      },
    },
    { title: "Tower" },
    { title: "Pier", image: { draft: "0b9c4f9e-3a52-4d8e-9a7f-1c2d3e4f5a6b", alt: "" } },
  ],
};

const editor: ItemEditor<ProjectsContent> = {
  id: "c1",
  cell: "cell-c1",
  content,
  active: true,
  open: null,
  onopen: () => {},
  onchange: () => {},
  closeFocus: () => null,
  formFocus: () => null,
  problem: undefined,
  padding: { top: 0, bottom: 0 },
  upload: async () => ({ ok: false, message: "", signIn: false }),
  uploaded: () => undefined,
};

/** Each project's markup, without the hydration markers. */
const items = (props: Record<string, unknown>) =>
  render(ProjectsBody, { props: { card: content, label: "Projects", owner: DID, ...props } as never })
    .body.replaceAll(/<!--[\s\S]*?-->/g, "")
    .split("<li data-project")
    .slice(1);

describe("ProjectsBody pictures", () => {
  for (const [name, props] of [
    ["to readers", {}],
    ["in the editor", { editor }],
  ] as const) {
    test(`a library image comes first, drawn and named by its description, ${name}`, () => {
      const [first = ""] = items(props);
      expect(first).toMatch(/^[^>]*>\s*<div data-picture/);
      expect(first).toContain('alt="The footbridge at dawn"');
      expect(first).not.toContain('role="img"');
      expect(first.indexOf("<img")).toBeLessThan(first.indexOf("Footbridge"));
    });

    test(`a project with no picture, or a draft one, has no tile, ${name}`, () => {
      const [, none = "", draft = ""] = items(props);
      expect(none).not.toContain("data-picture");
      expect(draft).not.toContain("data-picture");
    });

    test(`a picture from another account has no tile, ${name}`, () => {
      const [first = ""] = items({ ...props, owner: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" });
      expect(first).not.toContain("data-picture");
    });
  }
});
