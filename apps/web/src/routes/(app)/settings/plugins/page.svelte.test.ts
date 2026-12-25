// Settings › Plugins, for an installed plugin whose newer version asks for more.
import { render, screen, within } from "@testing-library/svelte";
import { expect, test } from "vitest";
import type { ActionData } from "./$types";
import Page from "./+page.svelte";

/** What the install action answers with when it asks what happens to what the plugin stored. */
const asked = (ticked: string[]): ActionData => ({
  pluginError: "Choose.",
  stepUp: false,
  changed: false,
  keptFor: { name: "hello", author: "did:web:unset.sh", ticked },
});

const plugin = {
  name: "hello",
  title: "Hello",
  version: "2.1.0",
  description: "Says hello.",
  author: "did:web:unset.sh",
  ui: "a".repeat(64),
  operations: [
    { id: "sh.unset.plugin.profile.read", consent: "Read your profile" },
    { id: "sh.unset.plugin.notify", consent: "Send you notices" },
  ],
  installation: { enabled: true, operations: ["sh.unset.plugin.profile.read"], authorChanged: false, askAgain: false },
  notAllowed: ["Send you notices"],
  by: "@unset.sh",
  openable: true,
};

test("an installed plugin that asks for a permission the member has not allowed says so and leaves it unticked", () => {
  render(Page, {
    props: { data: { stored: [], valuesStay: false, plugins: [plugin] } as never, params: {}, form: null },
  });
  expect(screen.getByText(/asks for 1 permission you have not allowed/)).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Send you notices" })).not.toBeChecked();
});

test("a plugin switched off for everyone says so; it cannot be added, and an installed one can be removed", () => {
  const off = { ...plugin, switchedOff: true, openable: false };
  const { unmount } = render(Page, {
    props: { data: { stored: [], valuesStay: false, plugins: [off] } as never, params: {}, form: null },
  });
  expect(screen.getByText(/Hello is switched off for everyone right now/)).toHaveTextContent("or remove it");
  expect(screen.getByRole("button", { name: "Remove Hello" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Save permissions" })).toBeEnabled();
  unmount();
  const absent = { ...off, installation: undefined };
  render(Page, {
    props: { data: { stored: [], valuesStay: false, plugins: [absent] } as never, params: {}, form: null },
  });
  expect(screen.getByRole("button", { name: "Add Hello" })).toBeDisabled();
});

test.each([
  ["its author changed", { authorChanged: true }],
  ["the consent lapsed", { askAgain: true }],
])("a plugin switched off for everyone after %s can be removed, but not added or narrowed", (_why, state) => {
  const off = {
    ...plugin,
    switchedOff: true,
    openable: false,
    installation: { ...plugin.installation, ...state },
  };
  render(Page, {
    props: { data: { stored: [], plugins: [off] } as never, params: {}, form: null },
  });
  expect(screen.getByText(/Hello is switched off for everyone right now/)).not.toHaveTextContent("take back");
  expect(screen.getByRole("button", { name: "Add Hello" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Remove Hello" })).toBeEnabled();
});

test("an installed plugin that is no longer offered can be removed, and not added or opened", () => {
  const withdrawn = [{ name: "notes", author: "did:web:unset.sh", enabled: true }];
  render(Page, {
    props: { data: { stored: [], valuesStay: false, plugins: [], withdrawn } as never, params: {}, form: null },
  });
  const section = within(screen.getByRole("region", { name: /notes/ }));
  expect(section.getByText(/isn't offered right now/)).toBeInTheDocument();
  expect(section.getAllByRole("button").map((button) => button.textContent.trim())).toEqual(["Remove notes"]);
  expect(section.queryByRole("link")).not.toBeInTheDocument();
});

test("a plugin with everything allowed shows no notice", () => {
  render(Page, {
    props: {
      data: { stored: [], valuesStay: false, plugins: [{ ...plugin, notAllowed: [] }] } as never,
      params: {},
      form: null,
    },
  });
  expect(screen.queryByText(/not allowed/)).not.toBeInTheDocument();
});

test("a refusal that asks to confirm shows the confirm step as plain forms, and the refusal", () => {
  const { unmount } = render(Page, {
    props: {
      data: {
        stored: [],
        valuesStay: false,
        plugins: [plugin],
        confirm: { authenticator: true, email: null, backupCodes: 0 },
      } as never,
      params: {},
      form: { pluginError: "Confirm it's you first.", stepUp: true } as never,
    },
  });
  expect(screen.getByLabelText("Code from your authenticator app")).toBeInTheDocument();
  expect(screen.getByText("Confirm it's you first.")).toBeInTheDocument();
  unmount();
  render(Page, {
    props: {
      data: { stored: [], valuesStay: false, plugins: [plugin], confirm: null } as never,
      params: {},
      form: { checked: true },
    },
  });
  // It follows a refused deletion of what a plugin stored as well as a refused permission.
  expect(
    screen.getByText("Confirmed for the next five minutes. Then repeat the action you chose."),
  ).toBeInTheDocument();
});

test("shows who wrote each plugin", () => {
  render(Page, {
    props: { data: { stored: [], valuesStay: false, plugins: [plugin] } as never, params: {}, form: null },
  });
  expect(screen.getByText("by @unset.sh")).toBeInTheDocument();
});

test("a plugin whose author changed says so, cannot be opened, and is added again rather than saved", () => {
  const changed = {
    ...plugin,
    by: "did:plc:newauthornewauthornewau",
    openable: false,
    installation: { ...plugin.installation, authorChanged: true },
  };
  render(Page, {
    props: { data: { stored: [], valuesStay: false, plugins: [changed] } as never, params: {}, form: null },
  });
  expect(
    screen.getByText(/comes from did:plc:newauthornewauthornewau, which is not an author you agreed to/),
  ).toBeInTheDocument();
  expect(screen.getByText(/Adding it deletes what was kept for you under its name/)).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add Hello" })).toBeInTheDocument();
  expect(screen.queryByText(/asks for 1 permission/)).not.toBeInTheDocument();
});

test("a plugin whose consent lapsed says so and that its data is kept, and is added again rather than saved", () => {
  const lapsed = { ...plugin, openable: false, installation: { ...plugin.installation, askAgain: true } };
  render(Page, {
    props: { data: { stored: [], valuesStay: false, plugins: [lapsed] } as never, params: {}, form: null },
  });
  expect(screen.getByText(/Hello is off until you check what it may do and add it again/)).toHaveTextContent(
    "What it stored for you is kept.",
  );
  expect(screen.getByRole("button", { name: "Add Hello" })).toHaveValue("yes");
  expect(screen.queryByText(/asks for 1 permission/)).not.toBeInTheDocument();
});

test("a plugin that stored something before asks what happens to it, and keeps what was ticked", () => {
  const absent = { ...plugin, installation: undefined };
  render(Page, {
    props: {
      data: { stored: [], valuesStay: true, plugins: [absent] } as never,
      params: {},
      form: asked(["sh.unset.plugin.notify"]),
    },
  });
  expect(screen.getByRole("button", { name: "Add and give it back" })).toHaveValue("use");
  expect(screen.getByRole("button", { name: "Delete it, then add" })).toHaveValue("delete");
  expect(screen.queryByRole("button", { name: "Add Hello" })).not.toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Read your profile" })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Send you notices" })).toBeChecked();
});

test("one whose removal did not finish is asked the same when it is added again, and is still added again", () => {
  const unfinished = {
    ...plugin,
    unfinished: true,
    openable: false,
    installation: { ...plugin.installation, enabled: false },
  };
  render(Page, {
    props: { data: { stored: [], valuesStay: true, plugins: [unfinished] } as never, params: {}, form: asked([]) },
  });
  const use = screen.getByRole<HTMLButtonElement>("button", { name: "Add and give it back" });
  expect(use.closest("details")).toHaveAttribute("open");
  expect(Object.fromEntries(new FormData(use.form ?? undefined, use))).toMatchObject({ again: "yes", kept: "use" });
  expect(screen.getByText(/has not finished/)).toHaveTextContent("still has to be removed");
  expect(screen.queryByText(/stored for you is deleted first/)).not.toBeInTheDocument();
});

test("what plugins stored is listed whether or not the plugin is there, and can be deleted", () => {
  const stored = [
    { key: "gone:did:web:unset.sh", name: "gone", author: "did:web:unset.sh", deleting: true },
    { key: "Odd", deleting: false },
  ];
  const { unmount } = render(Page, {
    props: { data: { stored, valuesStay: true, plugins: [], withdrawn: [] } as never, params: {}, form: null },
  });
  const section = within(screen.getByRole("region", { name: "Stored by plugins" }));
  expect(section.getByText("Unknown (Odd)")).toBeInTheDocument();
  expect(section.getAllByRole("button").map((button) => button.textContent.trim())).toEqual([
    "Delete what gone stored, again",
    "Delete what it stored",
  ]);
  unmount();
  render(Page, {
    props: { data: { stored: null, valuesStay: true, plugins: [], withdrawn: [] } as never, params: {}, form: null },
  });
  expect(screen.getByText(/can't be read right now/)).toBeInTheDocument();
});

test("a list of what plugins stored that is not all of it says so", () => {
  const data = {
    stored: [],
    moreStored: true,
    nextStored: "feed:did:web:a.example",
    storedAfter: null,
    valuesStay: true,
    plugins: [],
    withdrawn: [],
  };
  const { unmount } = render(Page, { props: { data: data as never, params: {}, form: null } });
  // The answer does not say whether the export has the rest.
  expect(screen.getByText("There is more in your account than this part of the list shows.")).toBeInTheDocument();
  unmount();
  render(Page, { props: { data: { ...data, moreStored: false, nextStored: null } as never, params: {}, form: null } });
  expect(screen.queryByText(/There is more in your account/)).toBeNull();
});
