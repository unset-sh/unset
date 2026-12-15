import { render, screen } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import LoadProblem from "./load-problem.svelte";

const at = vi.hoisted(() => ({ url: new URL("https://unset.test/explore?q=ada&/x") }));
vi.mock("$app/state", () => ({ page: at }));

test("says what couldn't load, that nothing changed, and links back to the same page", () => {
  render(LoadProblem, { props: { title: "People couldn't be loaded" } });
  expect(screen.getByText("People couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByText("Nothing was changed. Try again in a moment.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/explore?q=ada");
});
