import { describe, expect, test, vi } from "vitest";
import {
  CONTACT_LIMITS,
  type ItemContent,
  LINKS_LIMITS,
  type LinksContent,
  PICTURES_LIMITS,
  type PicturesContent,
  PROJECTS_LIMITS,
  type ProjectsContent,
  SKILLS_LIMITS,
} from "#lib/card-board/content.ts";
import type { ItemEditor } from "#lib/components/cards/item-editor.ts";
import { contentActions } from "./editor-content-actions.ts";

const operations = (addingPicture = false) => ({
  openForm: vi.fn<(which: 0 | "add") => void>(),
  editCode: vi.fn<() => void>(),
  addPicture: vi.fn<() => void>(),
  changeContent: vi.fn<ItemEditor["onchange"]>(),
  addingPicture,
});

const expectIdle = (ops: ReturnType<typeof operations>) => {
  for (const callback of [ops.openForm, ops.editCode, ops.addPicture, ops.changeContent]) {
    expect(callback).not.toHaveBeenCalled();
  }
};

const pictures = (count: number): PicturesContent => ({
  kind: "pictures",
  images: Array.from({ length: count }, (_, at) => ({
    image: { uri: `at://did:plc:example/sh.unset.image/picture-${at}`, cid: "bafy-picture" },
    alt: "A bridge at dusk",
    crop: { aspect: "2:1", x: 0, y: 1000, width: 10000, height: 5000 },
  })),
});

describe("contentActions", () => {
  test("content without an item editor adds no menu rows or side effects", () => {
    const ops = operations();
    expect(contentActions(null, ops)).toEqual({});
    expectIdle(ops);
  });

  test("a code card opens only its code editor when selected", () => {
    const ops = operations();
    const actions = contentActions({ kind: "code", text: "const answer = 42;" }, ops);
    expect(actions.items).toBeUndefined();
    expect(actions.edit?.label).toBe("Edit code…");
    expectIdle(ops);

    actions.edit?.onedit();

    expect(ops.editCode.mock.calls).toEqual([[]]);
    expect(ops.openForm).not.toHaveBeenCalled();
    expect(ops.addPicture).not.toHaveBeenCalled();
    expect(ops.changeContent).not.toHaveBeenCalled();
  });

  test("an article opens its first item form when selected", () => {
    const ops = operations();
    const actions = contentActions({ kind: "article", uri: "https://example.com/article", title: "A bridge" }, ops);
    expect(actions.items).toBeUndefined();
    expect(actions.edit?.label).toBe("Edit article…");
    expectIdle(ops);

    actions.edit?.onedit();

    expect(ops.openForm.mock.calls).toEqual([[0]]);
    expect(ops.editCode).not.toHaveBeenCalled();
    expect(ops.addPicture).not.toHaveBeenCalled();
    expect(ops.changeContent).not.toHaveBeenCalled();
  });

  test.each([
    {
      label: "Add button",
      limit: CONTACT_LIMITS.buttons,
      content: (count: number): ItemContent => ({
        kind: "contact",
        buttons: Array.from({ length: count }, () => ({ type: "email", address: "hello@example.com" })),
      }),
    },
    {
      label: "Add skill",
      limit: SKILLS_LIMITS.items,
      content: (count: number): ItemContent => ({ kind: "skills", items: Array.from({ length: count }, () => "Rust") }),
    },
    {
      label: "Add project",
      limit: PROJECTS_LIMITS.items,
      content: (count: number): ItemContent => ({
        kind: "projects",
        items: Array.from({ length: count }, () => ({ title: "Bridge" })),
      }),
    },
    {
      label: "Add picture",
      limit: PICTURES_LIMITS.images,
      content: pictures,
    },
    {
      label: "Add link",
      limit: LINKS_LIMITS.items,
      content: (count: number): ItemContent => ({
        kind: "links",
        items: Array.from({ length: count }, () => ({ uri: "https://example.com/" })),
      }),
    },
  ])("keeps $label available until its content limit, then retains the disabled row", ({ label, limit, content }) => {
    const ops = operations();
    const underLimit = content(limit - 1);
    const available = contentActions(underLimit, ops);
    const full = contentActions(content(limit), ops);
    expect(available.edit).toBeUndefined();
    expect(full.edit).toBeUndefined();
    expect(available.items?.add).toMatchObject({ label, canAdd: true });
    expect(full.items?.add).toMatchObject({ label, canAdd: false });
    expectIdle(ops);
    if (underLimit.kind === "contact" || underLimit.kind === "skills") {
      expect(available.items?.show).toBeUndefined();
    }

    available.items?.add?.onadd();

    if (underLimit.kind === "pictures") {
      // Assert before any await: the route needs this call in the menu selection handler.
      expect(ops.addPicture.mock.calls).toEqual([[]]);
      expect(ops.openForm).not.toHaveBeenCalled();
    } else {
      expect(ops.openForm.mock.calls).toEqual([["add"]]);
      expect(ops.addPicture).not.toHaveBeenCalled();
    }
    expect(ops.editCode).not.toHaveBeenCalled();
    expect(ops.changeContent).not.toHaveBeenCalled();
  });

  test("a picture add in progress disables the row until the next menu sees it finished", () => {
    const content = pictures(1);
    for (const addingPicture of [false, true, false]) {
      const ops = operations(addingPicture);
      expect(contentActions(content, ops).items?.add).toMatchObject({
        label: "Add picture",
        canAdd: !addingPicture,
      });
      expectIdle(ops);
    }
  });

  test("projects default to descriptions, honor titles only, and preserve content when choosing either", () => {
    const content: ProjectsContent = {
      kind: "projects",
      title: "Work",
      items: [
        {
          title: "Bridge",
          description: "A footbridge",
          uri: "https://example.com/bridge",
          image: {
            image: { uri: "at://did:plc:example/sh.unset.image/picture-0", cid: "bafy-picture" },
            alt: "A bridge at dusk",
            crop: { aspect: "2:1", x: 0, y: 1000, width: 10000, height: 5000 },
          },
        },
      ],
    };
    const before = structuredClone(content);
    const ops = operations();
    const choices = contentActions(content, ops).items?.show;
    expect(choices?.map(({ label, checked }) => [label, checked])).toEqual([
      ["With descriptions", true],
      ["Titles only", false],
    ]);
    expect(contentActions({ ...content, show: "titles" }, ops).items?.show?.map(({ checked }) => checked)).toEqual([
      false,
      true,
    ]);
    expectIdle(ops);

    choices?.[0]?.onSelect();
    choices?.[1]?.onSelect();

    expect(ops.changeContent.mock.calls).toEqual([
      [
        { kind: "projects", title: "Work", items: before.items, show: "full" },
        { message: "Projects shown with descriptions" },
      ],
      [
        { kind: "projects", title: "Work", items: before.items, show: "titles" },
        { message: "Projects shown as titles only" },
      ],
    ]);
    expect(content).toEqual(before);
    expect(ops.openForm).not.toHaveBeenCalled();
    expect(ops.editCode).not.toHaveBeenCalled();
    expect(ops.addPicture).not.toHaveBeenCalled();
  });

  test("pictures default to a carousel, honor a mosaic, and preserve image uses for every choice", () => {
    const content = pictures(1);
    const before = structuredClone(content);
    const ops = operations();
    const choices = contentActions(content, ops).items?.show;
    expect(choices?.map(({ label, checked }) => [label, checked])).toEqual([
      ["One picture", false],
      ["Carousel", true],
      ["Mosaic", false],
    ]);
    expect(contentActions({ ...content, show: "mosaic" }, ops).items?.show?.map(({ checked }) => checked)).toEqual([
      false,
      false,
      true,
    ]);
    expectIdle(ops);

    choices?.[0]?.onSelect();
    choices?.[1]?.onSelect();
    choices?.[2]?.onSelect();

    expect(ops.changeContent.mock.calls).toEqual([
      [{ kind: "pictures", images: before.images, show: "one" }, { message: "Pictures shown as one picture" }],
      [{ kind: "pictures", images: before.images, show: "carousel" }, { message: "Pictures shown as a carousel" }],
      [{ kind: "pictures", images: before.images, show: "mosaic" }, { message: "Pictures shown as a mosaic" }],
    ]);
    expect(content).toEqual(before);
    expect(ops.openForm).not.toHaveBeenCalled();
    expect(ops.editCode).not.toHaveBeenCalled();
    expect(ops.addPicture).not.toHaveBeenCalled();
  });

  test("links default to a list, honor icons, and preserve link details when choosing either", () => {
    const content: LinksContent = {
      kind: "links",
      title: "Elsewhere",
      items: [{ uri: "https://example.com/", label: "Site", description: "My work", icon: "website" }],
    };
    const before = structuredClone(content);
    const ops = operations();
    const choices = contentActions(content, ops).items?.show;
    expect(choices?.map(({ label, checked }) => [label, checked])).toEqual([
      ["List", true],
      ["Icons", false],
    ]);
    expect(contentActions({ ...content, show: "icons" }, ops).items?.show?.map(({ checked }) => checked)).toEqual([
      false,
      true,
    ]);
    expectIdle(ops);

    choices?.[0]?.onSelect();
    choices?.[1]?.onSelect();

    expect(ops.changeContent.mock.calls).toEqual([
      [{ kind: "links", title: "Elsewhere", items: before.items, show: "list" }, { message: "Links shown as a list" }],
      [{ kind: "links", title: "Elsewhere", items: before.items, show: "icons" }, { message: "Links shown as icons" }],
    ]);
    expect(content).toEqual(before);
    expect(ops.openForm).not.toHaveBeenCalled();
    expect(ops.editCode).not.toHaveBeenCalled();
    expect(ops.addPicture).not.toHaveBeenCalled();
  });
});

describe("a card's sensitive pictures", () => {
  test("pictures, projects and articles offer labels; marking one keeps the content and says what changed", () => {
    const ops = operations();
    const content = { ...pictures(1), show: "mosaic" as const };
    const actions = contentActions(content, ops);
    expect(actions.labels?.chosen).toEqual([]);
    actions.labels?.onlabels(["graphic-media", "nudity"]);
    expect(ops.changeContent.mock.calls).toEqual([
      [{ ...content, labels: ["nudity", "graphic-media"] }, { message: "Marked pictures as nudity" }],
    ]);

    const marked = contentActions({ ...content, labels: ["nudity"] }, ops);
    marked.labels?.onlabels([]);
    expect(ops.changeContent.mock.calls[1]).toEqual([content, { message: "Unmarked pictures as nudity" }]);

    expect(contentActions({ kind: "projects", items: [] }, ops).labels).toBeDefined();
    expect(contentActions({ kind: "article", uri: "https://a.example/", title: "A" }, ops).labels).toBeDefined();
    expect(contentActions({ kind: "links", items: [] }, ops).labels).toBeUndefined();
    expect(contentActions({ kind: "code", text: "" }, ops).labels).toBeUndefined();
  });

  test("changing how pictures show keeps their labels", () => {
    const ops = operations();
    contentActions({ ...pictures(1), labels: ["porn"] }, ops).items?.show?.[0]?.onSelect();
    expect(ops.changeContent.mock.calls[0]?.[0]).toEqual({ ...pictures(1), show: "one", labels: ["porn"] });
  });
});
