// projects-body.svelte rendered: a project whose picture is a library image shows it first, above its
// title, as a picture tile; one with no picture, or a draft one, has no tile, as brand's projects recipe expects. A
// picture is drawn only from the page owner's account (library-image.ts).
import { render, within } from "@testing-library/svelte";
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
  restored: null,
  problem: undefined,
  padding: { top: 0, bottom: 0 },
  upload: async () => ({ ok: false, message: "", signIn: false, reconnect: false }),
  uploaded: () => undefined,
};

/** Each project's list item. */
const items = (props: Record<string, unknown>) => [
  ...render(ProjectsBody, {
    props: { card: content, label: "Projects", owner: DID, ...props },
  }).container.querySelectorAll<HTMLElement>("li[data-project]"),
];

describe("ProjectsBody pictures", () => {
  for (const [name, props] of [
    ["to readers", {}],
    ["in the editor", { editor }],
  ] as const) {
    test(`a library image comes first, drawn and named by its description, ${name}`, () => {
      const [first] = items(props);
      expect(first?.firstElementChild).toHaveAttribute("data-picture");
      const image = within(first as HTMLElement).getByAltText("The footbridge at dawn");
      expect(first?.querySelector('[role="img"]')).toBeNull();
      expect(image.compareDocumentPosition(within(first as HTMLElement).getByText("Footbridge"))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    test(`a project with no picture, or a draft one, has no tile, ${name}`, () => {
      const [, none, draft] = items(props);
      expect(none?.querySelector("[data-picture]")).toBeNull();
      expect(draft?.querySelector("[data-picture]")).toBeNull();
    });

    test(`a picture from another account has no tile, ${name}`, () => {
      const [first] = items({ ...props, owner: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" });
      expect(first?.querySelector("[data-picture]")).toBeNull();
    });
  }
});
