// Where keyboard focus is after a confirmation closes (WCAG 2.2 SC 2.4.3): on the control that opened it, or on the
// nearest one still there when that has gone. The three shared confirmations, opened and closed for real.
import { render, screen, waitFor } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import RelationActions from "#lib/profile/relation-actions.svelte";
import ConfirmAction from "./confirm-action.svelte";
import ConfirmDialog from "./confirm-dialog.svelte";
import LeaveUnsaved from "./leave-unsaved.svelte";

const router = vi.hoisted(() => ({ leaving: undefined as ((navigation: unknown) => void) | undefined }));
vi.mock("$app/navigation", async (original) => ({
  ...(await original<typeof import("$app/navigation")>()),
  beforeNavigate: (callback: (navigation: unknown) => void) => (router.leaving = callback),
}));
vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/@ada.example.com") } }));

// jsdom has no layout, and focus return asks whether a control is drawn: here, one in the document and not hidden is.
beforeAll(() => {
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (this.isConnected && this.closest("[hidden]") === null ? [new DOMRect()] : []) as unknown as DOMRectList;
  });
});
afterAll(() => vi.restoreAllMocks());
beforeEach(() => document.body.replaceChildren());

/** A section holding the given buttons, by name. */
function section(...names: string[]): HTMLButtonElement[] {
  const home = document.body.appendChild(document.createElement("section"));
  return names.map((name) => home.appendChild(Object.assign(document.createElement("button"), { textContent: name })));
}
const closed = (role: "dialog" | "alertdialog") => waitFor(() => expect(screen.queryByRole(role)).toBeNull());

test("cancelling a question, by button or Escape, puts focus back on the button that asked", async () => {
  const user = userEvent.setup();
  render(RelationActions, {
    props: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", name: "Ada", follow: "none", friend: "accepted" },
  });
  const opener = screen.getByRole("button", { name: "Friends with Ada. End the friendship" });
  for (const close of [
    () => user.click(screen.getByRole("button", { name: "Cancel" })),
    () => user.keyboard("{Escape}"),
  ]) {
    await user.click(opener);
    const question = await screen.findByRole("alertdialog");
    await waitFor(() => expect(question).toContainElement(document.activeElement as HTMLElement));
    await close();
    await closed("alertdialog");
    await waitFor(() => expect(opener).toHaveFocus());
  }
});

test("when the button that asked has gone, focus goes to the nearest one still there", async () => {
  const user = userEvent.setup();
  const [opener, neighbour] = section("Remove", "Add another");
  const view = render(ConfirmAction, {
    props: {
      key: "remove",
      title: "Remove it?",
      description: "It goes.",
      action: "?/remove",
      confirmLabel: "Remove it",
    },
  });
  opener?.focus();
  view.component.openFrom(opener ?? null);
  await screen.findByRole("alertdialog");
  opener?.remove();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await closed("alertdialog");
  await waitFor(() => expect(neighbour).toHaveFocus());
});

test.each([
  ["stays", false],
  ["has gone", true],
])("after Confirm it's you closes, focus is right when the button that asked %s", async (_, gone) => {
  const user = userEvent.setup();
  const [opener, neighbour] = section("Delete", "Other");
  const view = render(ConfirmDialog, {
    props: { methods: { passkeys: 0, authenticator: true, backupCodes: 0, email: null } },
  });
  opener?.focus();
  const answer = view.component.ask();
  await screen.findByRole("dialog");
  if (gone) opener?.remove();
  await user.keyboard("{Escape}");
  await closed("dialog");
  expect(await answer).toContain("Nothing was confirmed");
  await waitFor(() => expect(gone ? neighbour : opener).toHaveFocus());
});

test("keeping on editing returns focus to what the member used to leave", async () => {
  const user = userEvent.setup();
  const [link] = section("Home");
  render(LeaveUnsaved, { props: { unsaved: () => true } });
  link?.focus();
  const url = new URL("/home", location.href);
  router.leaving?.({ type: "link", willUnload: false, to: { url }, cancel: () => undefined });
  await screen.findByRole("alertdialog");
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  await closed("alertdialog");
  await waitFor(() => expect(link).toHaveFocus());
});
