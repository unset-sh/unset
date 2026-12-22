import { fireEvent, render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/appearance") } }));

type Props = Parameters<typeof Page>[1];

test("a page look that failed to load says so with Try again", () => {
  render(Page, {
    props: { data: { theme: "system", pageStyle: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your page's look couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/settings/appearance");
});

const saved = { accent: "orange", typography: "default" };
const answered = (form: object) =>
  render(Page, { props: { data: { theme: "system", pageStyle: saved }, form } as unknown as Props });

test("a saved look says so until the member changes a choice", async () => {
  answered({ styleSaved: saved });
  expect(screen.getByRole("status")).toHaveTextContent("Saved. Your page shows it now.");
  await fireEvent.click(screen.getByRole("radio", { name: "Violet" }));
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  expect(screen.queryByRole("status")).toBeNull();
});

test("a saved theme says so until the member changes it, and a change to the look leaves it", async () => {
  answered({ saved: "dark" });
  await fireEvent.click(screen.getByRole("radio", { name: "Violet" }));
  expect(screen.getByRole("status")).toHaveTextContent("Saved.");
  await fireEvent.click(screen.getByRole("radio", { name: /^Light/ }));
  expect(screen.queryByRole("status")).toBeNull();
});
