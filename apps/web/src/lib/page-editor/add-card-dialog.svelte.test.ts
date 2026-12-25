import { render, screen } from "@testing-library/svelte";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { CARD_KINDS, KIND_ORDER } from "#lib/components/cards/registry.ts";
import AddCardDialog from "./add-card-dialog.svelte";

test("offers every kind of card in the registry's order, and hands on the one pressed", async () => {
  const onadd = vi.fn();
  render(AddCardDialog, { open: true, onadd, onCloseAutoFocus: () => {} });
  const offered = screen.getAllByRole("button").filter((button) => button.textContent.trim() !== "Close");
  expect(offered.map((button) => button.querySelector(".font-semibold")?.textContent)).toEqual(
    KIND_ORDER.map((kind) => CARD_KINDS[kind].name),
  );
  await userEvent.click(screen.getByText(CARD_KINDS[KIND_ORDER[2]].name));
  expect(onadd.mock.calls).toEqual([[KIND_ORDER[2]]]);
});
