import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
import type { ComponentProps } from "svelte";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/appearance") } }));

// use:enhance, as SvelteKit runs it: the form is read as it is submitted, and the test gives the held answer.
const server = vi.hoisted(() => ({ sent: [] as FormData[], answer: (_: unknown): void => undefined }));
vi.mock("$app/forms", () => ({
  enhance: (form: HTMLFormElement, submit: import("$app/forms").SubmitFunction) => {
    const send = async (event: SubmitEvent) => {
      event.preventDefault();
      const formData = new FormData(form);
      let cancelled = false;
      const held = new Promise<unknown>((give) => (server.answer = give));
      const done = await submit({ formData, cancel: () => (cancelled = true) } as never);
      if (cancelled) return;
      server.sent.push(formData);
      await done?.({ result: await held, update: () => Promise.resolve() } as never);
    };
    const listener = (event: SubmitEvent) => void send(event);
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
}));
beforeEach(() => {
  server.sent = [];
  delete document.documentElement.dataset["theme"];
});

type Props = Parameters<typeof Page>[1];

/** What the page says of a save now. */
const said = () =>
  screen
    .queryAllByRole("status")
    .map((line) => line.textContent.trim())
    .filter((line) => line !== "");

test("a page look that failed to load says so with Try again", () => {
  render(Page, {
    props: { data: { theme: "system", pageStyle: null }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your page's look couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/settings/appearance");
});

const saved = { accent: "orange", typography: "default", cid: "opened" };
const answered = (form: object, pageStyle: object = saved) =>
  render(Page, { props: { data: { theme: "system", pageStyle, ownActor: "did:plc:anna" }, form } as unknown as Props });

test("a saved look says so until the member changes a choice", async () => {
  answered({ styleSaved: saved });
  expect(said()).toEqual(["Saved. Your page shows it now."]);
  await fireEvent.click(screen.getByRole("radio", { name: "Violet" }));
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  expect(said()).toEqual([]);
});

test("a saved theme says so until the member changes it, and a change to the look leaves it", async () => {
  answered({ saved: "dark" });
  await fireEvent.click(screen.getByRole("radio", { name: "Violet" }));
  expect(said()).toEqual(["Saved."]);
  await fireEvent.click(screen.getByRole("radio", { name: /^Light/ }));
  expect(said()).toEqual([]);
});

const region = (name: string) => screen.getByRole("region", { name });
const choose = (name: RegExp | string) => fireEvent.click(screen.getByRole("radio", { name }));
const press = async (name: string) => {
  const before = server.sent.length;
  const button = screen.getByRole("button", { name });
  button.focus();
  await fireEvent.click(button);
  await waitFor(() => expect(server.sent).toHaveLength(before + 1));
  return button;
};
const saveTheme = () => press("Save theme");
const saveLook = () => press("Save your page's look");

test("saving the theme wears it in place and keeps an unsaved colour and typeface", async () => {
  answered({});
  await choose("Violet");
  await choose(/^Classic/);
  await choose(/^Light/);
  const button = await saveTheme();
  server.answer({ type: "success", data: { saved: "light" } });
  await waitFor(() => expect(said()).toEqual(["Saved."]));
  expect(document.documentElement.dataset["theme"]).toBe("light");
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  expect(screen.getByRole("radio", { name: /^Classic/ })).toBeChecked();
  expect(button).toHaveFocus();
  // The look still goes as a change of the saved one.
  await saveLook();
  expect(Object.fromEntries(server.sent.at(-1) as FormData)).toMatchObject({
    accent: "violet",
    "was-accent": "orange",
    "was-typography": "default",
  });
});

test("saving the look keeps an unsaved theme, and a choice made while the save is out", async () => {
  answered({});
  await choose(/^Dark/);
  await choose("Violet");
  await saveLook();
  await choose("Orange");
  server.answer({ type: "success", data: { styleSaved: { accent: "violet", typography: "default", cid: "saved" } } });
  await waitFor(() =>
    expect(region("Your page's look").querySelector("form")).not.toHaveAttribute("aria-busy", "true"),
  );
  expect(screen.getByRole("radio", { name: /^Dark/ })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Orange" })).toBeChecked();
  // What was saved is not what is chosen now, so nothing says Saved.
  expect(said()).toEqual([]);
  await saveLook();
  expect(server.sent.map((form) => form.get("was-cid"))).toEqual(["opened", "saved"]);
  expect(Object.fromEntries(server.sent.at(-1) as FormData)).toMatchObject({
    accent: "orange",
    "was-accent": "violet",
  });
});

test("a refused save says why on its own form and keeps what was chosen on both", async () => {
  answered({});
  await choose("Violet");
  await choose(/^Light/);
  await saveLook();
  server.answer({
    type: "failure",
    status: 400,
    data: { styleError: "Could not be saved.", attempted: { accent: "violet" } },
  });
  expect(await within(region("Your page's look")).findByText("Could not be saved.")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  await saveTheme();
  server.answer({ type: "error", error: new Error("no network") });
  expect(await within(region("Colour theme")).findByText(/didn't go through/)).toBeInTheDocument();
  expect(within(region("Your page's look")).getByText("Could not be saved.")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: /^Light/ })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  expect(document.documentElement.dataset["theme"]).toBeUndefined();
  await saveLook();
  server.answer({ type: "error", error: new Error("no network") });
  expect(await within(region("Your page's look")).findByText(/didn't go through/)).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
});

test("a member without a page is shown both ways to one, each in a new tab, and the same choice is saved after it", async () => {
  answered({});
  await choose("Violet");
  await saveLook();
  server.answer({
    type: "failure",
    status: 409,
    data: { styleError: "You don't have a page yet.", attempted: { accent: "violet" }, noPage: true },
  });
  const look = within(region("Your page's look"));
  const card = await look.findByRole("link", { name: "Add a first card (opens in a new tab)" });
  expect(card).toHaveAttribute("href", "/me/@did:plc:anna");
  // A page that has gone, or was never made after its level was chosen, takes no card before that is chosen again.
  const privacy = look.getByRole("link", { name: "Choose who can see your page (opens in a new tab)" });
  expect(privacy).toHaveAttribute("href", "/settings/privacy");
  for (const link of [card, privacy]) expect(link).toHaveAttribute("target", "_blank");
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  expect(said()).toEqual([]);
  await saveLook();
  expect(Object.fromEntries(server.sent.at(-1) as FormData)).toMatchObject({ accent: "violet", "was-cid": "opened" });
  server.answer({ type: "success", data: { styleSaved: { accent: "violet", typography: "default", cid: "saved" } } });
  await waitFor(() => expect(said()).toEqual(["Saved. Your page shows it now."]));
  expect(screen.queryByRole("link", { name: /opens in a new tab/ })).toBeNull();
});

test("a conflict keeps the choice, names the newer version, and only a second save replaces it", async () => {
  answered({});
  await choose("Violet");
  await saveLook();
  server.answer({
    type: "failure",
    status: 409,
    data: {
      styleError: "It changed somewhere else.",
      attempted: { accent: "violet" },
      current: { accent: "green", typography: "classic", cid: "newer" },
    },
  });
  expect(await screen.findByText("Your page now has the colour Green and the typeface Classic.")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  // Only the colour was chosen here, so the newer typeface stays.
  expect(screen.getByRole("radio", { name: /^Classic/ })).toBeChecked();
  await saveLook();
  expect(Object.fromEntries(server.sent.at(-1) as FormData)).toMatchObject({
    accent: "violet",
    "was-accent": "green",
    typography: "classic",
    "was-typography": "classic",
    // The next save is made over the version just shown.
    "was-cid": "newer",
  });
});

test("the newer version can be taken instead", async () => {
  const newer = { accent: "green", typography: "classic" };
  answered({ styleError: "It changed somewhere else.", attempted: { accent: "violet" }, current: newer }, newer);
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
  await fireEvent.click(screen.getByRole("link", { name: "Use that version" }));
  await waitFor(() => expect(screen.getByRole("radio", { name: "Green" })).toHaveFocus());
  expect(screen.getByRole("radio", { name: "Green" })).toBeChecked();
  expect(screen.queryByText("It changed somewhere else.")).toBeNull();
});

test("a look that cannot be read again later keeps the form and what was chosen", async () => {
  const view = answered({});
  await choose("Violet");
  await view.rerender({ data: { theme: "dark", pageStyle: null } } as unknown as Props);
  expect(screen.getByRole("radio", { name: /^Dark/ })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Violet" })).toBeChecked();
});

test("a look read again while a choice is unsaved keeps the version the choice was made over", async () => {
  const view = answered({});
  const reread = (pageStyle: object) =>
    view.rerender({ data: { theme: "system", pageStyle }, form: {} } as unknown as ComponentProps<typeof Page>);
  await choose("Violet");
  await reread({ accent: "green", typography: "default", cid: "newer" });
  await saveLook();
  expect(server.sent.at(-1)?.get("was-cid")).toBe("opened");
});
