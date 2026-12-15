import {
  type ArticleContent,
  type CodeContent,
  type EmbedContent,
  CONTACT_LIMITS,
  type ItemContent,
  type PicturesContent,
  type ProjectsContent,
  LINKS_LIMITS,
  PICTURES_LIMITS,
  PROJECTS_LIMITS,
  SKILLS_LIMITS,
  withLabels,
  withPicturesShow,
  withProjectsShow,
  withShow,
} from "#lib/card-board/content.ts";
import { LABELS } from "#lib/image-library/sensitive.ts";
import {
  type CardActions,
  type LabelsActions,
  type ItemsActions,
  LINKS_SHOW_OPTIONS,
  PICTURES_SHOW_OPTIONS,
  PROJECTS_SHOW_OPTIONS,
  showChoices,
} from "./card-actions.ts";
import type { ItemEditor } from "#lib/components/cards/item-editor.ts";

type ContentOperations = {
  openForm: (which: 0 | "add") => void;
  editCode: () => void;
  addPicture: () => void;
  changeContent: ItemEditor["onchange"];
  addingPicture: boolean;
};

/**
 * A card's menu rows for what it holds: "Edit code…" or "Edit article…" for a card with one form, else its items'.
 */
export function contentActions(
  content: ItemContent | null,
  operations: ContentOperations,
): Pick<CardActions, "items" | "edit" | "labels"> {
  if (content === null) return {};
  if (content.kind === "code") return { edit: { label: "Edit code…", onedit: () => operations.editCode() } };
  if (content.kind === "article") {
    return {
      edit: { label: "Edit article…", onedit: () => operations.openForm(0) },
      labels: labelsActions(content, operations),
    };
  }
  if (content.kind === "embed") return { edit: { label: "Edit embed…", onedit: () => operations.openForm(0) } };
  const items = itemsActions(content, operations);
  return content.kind === "pictures" || content.kind === "projects"
    ? { items, labels: labelsActions(content, operations) }
    : { items };
}

/** The card's self-labels as checkbox rows; turning one on or off changes the content and says which. */
function labelsActions(
  content: PicturesContent | ProjectsContent | ArticleContent,
  { changeContent }: ContentOperations,
): LabelsActions {
  const chosen = content.labels ?? [];
  return {
    chosen,
    onlabels: (labels) => {
      const turned = LABELS.find(({ label }) => labels.includes(label) !== chosen.includes(label));
      const message =
        turned === undefined
          ? "Sensitive pictures unchanged"
          : `${labels.includes(turned.label) ? "Marked" : "Unmarked"} pictures as ${turned.name.toLowerCase()}`;
      changeContent(withLabels(content, labels), { message });
    },
  };
}

/** A card's menu rows for its items: add one, and how a links, projects or pictures card shows them. A card at its limit keeps the row, disabled. */
function itemsActions(
  content: Exclude<ItemContent, CodeContent | ArticleContent | EmbedContent>,
  { openForm, addPicture, changeContent, addingPicture }: ContentOperations,
): ItemsActions {
  const add = (label: string, canAdd: boolean) => ({ label, canAdd, onadd: () => openForm("add") });
  switch (content.kind) {
    case "contact":
      return { add: add("Add button", content.buttons.length < CONTACT_LIMITS.buttons) };
    case "skills":
      return { add: add("Add skill", content.items.length < SKILLS_LIMITS.items) };
    case "projects":
      return {
        add: add("Add project", content.items.length < PROJECTS_LIMITS.items),
        show: showChoices(PROJECTS_SHOW_OPTIONS, content.show ?? "full", (show) =>
          changeContent(withProjectsShow(content, show), {
            message: `Projects shown ${show === "full" ? "with descriptions" : "as titles only"}`,
          }),
        ),
      };
    case "pictures":
      // Its add row clicks the card's file field in the row's own select handler, so the browser still counts the
      // member's action and opens the chooser (pictures-body.svelte); the file goes to web's POST /me/images.
      return {
        add: {
          label: "Add picture",
          canAdd: content.images.length < PICTURES_LIMITS.images && !addingPicture,
          onadd: () => addPicture(),
        },
        show: showChoices(PICTURES_SHOW_OPTIONS, content.show ?? "carousel", (show) =>
          changeContent(withPicturesShow(content, show), {
            message: `Pictures shown as ${show === "one" ? "one picture" : `a ${show}`}`,
          }),
        ),
      };
    case "links":
      return {
        add: add("Add link", content.items.length < LINKS_LIMITS.items),
        show: showChoices(LINKS_SHOW_OPTIONS, content.show ?? "list", (show) =>
          changeContent(withShow(content, show), {
            message: `Links shown as ${show === "list" ? "a list" : "icons"}`,
          }),
        ),
      };
  }
}
