// Starting a community: a refusal takes focus with what was typed kept, and the wait is said while the form is sent.
import { fireEvent, render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

type Props = Parameters<typeof Page>[1];
const opened = (form: object | null) =>
  render(Page, { props: { data: { handleDomain: ".c.unset.test" }, form } as unknown as Props });

test("a refusal takes focus, and what was typed and chosen is still there", () => {
  opened({
    error: "That address is taken.",
    values: { displayName: "Potters", name: "potters", description: "Clay", joinPolicy: "approval" },
  });
  expect(screen.getByRole("alert")).toHaveTextContent("That address is taken.");
  expect(screen.getByRole("alert")).toHaveFocus();
  expect(screen.getByLabelText("Name")).toHaveValue("Potters");
  expect(screen.getByLabelText("Address")).toHaveValue("potters");
  expect(screen.getByRole("radio", { name: /^Ask to join/ })).toBeChecked();
});

test("sending the form says it is being started, and coming back to the page clears that", async () => {
  opened(null);
  const said = screen.getByRole("status");
  expect(said.textContent).toBe("");
  const form = screen.getByRole("button", { name: "Start community" }).closest("form") as HTMLFormElement;
  // jsdom sends no form; the page only needs to hear the submit.
  form.addEventListener("submit", (event) => event.preventDefault());
  await fireEvent.submit(form);
  expect(said).toHaveTextContent("Starting community…");
  await fireEvent(window, new Event("pageshow"));
  expect(said.textContent).toBe("");
});

test("the ways to join are one named choice", () => {
  opened(null);
  expect(screen.getByRole("group", { name: "How people join" })).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: /^Open/ })).toBeChecked();
});
