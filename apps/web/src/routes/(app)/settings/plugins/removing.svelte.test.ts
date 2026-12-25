// Removing a plugin, or what one stored, from Settings › Plugins, each form sent to the page's own actions: only what backend answers is made up.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { actions, load } from "./+page.server.ts";
import Page from "./+page.svelte";

/** An action's answer as the browser gets it. */
type Result = { readonly type: "success" | "failure"; readonly status: number; readonly data: object };
const { accounts, browser } = vi.hoisted(() => ({
  accounts: {
    plugins: vi.fn(),
    pluginData: vi.fn(),
    installPlugin: vi.fn(),
    removePlugin: vi.fn(),
    deletePluginData: vi.fn(),
    confirmMethods: vi.fn(),
  },
  browser: {
    send: (_action: string, _body: FormData): Promise<Result> => Promise.reject(new Error("not set")),
    apply: (_result: Result): Promise<void> => Promise.resolve(),
    refresh: (): Promise<void> => Promise.resolve(),
  },
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));
vi.mock("$app/server", () => ({ getRequestEvent: () => undefined }));
// use:enhance, as SvelteKit runs it: the form's fields and the pressed button go to the action the button or form names.
vi.mock("$app/forms", () => ({
  enhance: (form: HTMLFormElement, submit: import("$app/forms").SubmitFunction) => {
    const send = async (event: SubmitEvent) => {
      event.preventDefault();
      const submitter = event.submitter as HTMLButtonElement;
      const action = submitter.getAttribute("formaction") ?? form.getAttribute("action") ?? "";
      const formData = new FormData(form, submitter);
      const done = await submit({ formElement: form, submitter, formData } as never);
      const result = await browser.send(action, formData);
      const update = async ({ refreshAll = result.type === "success" } = {}) => {
        if (refreshAll) await browser.refresh();
        await browser.apply(result);
      };
      await done?.({ result, update } as never);
    };
    const listener = (event: SubmitEvent) => void send(event);
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
}));

const READ = "sh.unset.plugin.profile.read";
const AUTHOR = "did:web:unset.sh";
const hello = {
  name: "hello",
  title: "Hello",
  version: "1.0.0",
  description: "Says hello.",
  author: AUTHOR,
  ui: "a".repeat(64),
  operations: [{ id: READ, consent: "Read your profile" }],
  switchedOff: false,
};
const held = (enabled: boolean) => ({
  ...hello,
  installation: { enabled, operations: [READ], authorChanged: false, askAgain: false },
});
const listed = (plugins: object[], withdrawn: object[] = []) =>
  accounts.plugins.mockResolvedValue({ ok: true, valuesStay: false, plugins, withdrawn });
const NOT_REMOVED = { ok: false, code: "plugins.not_removed" };

const event = (body?: FormData, search = "") => ({
  url: new URL(`https://unset.test/settings/plugins${search}`),
  locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5_000) },
  cookies: {},
  request: new Request("https://unset.test/settings/plugins", { method: "POST", ...(body && { body }) }),
});
const open = async (search = "") => {
  let form: unknown = null;
  const props = async () => ({ data: await load(event(undefined, search) as never), params: {}, form }) as never;
  const view = render(Page, { props: await props() });
  browser.refresh = async () => view.rerender(await props());
  browser.send = async (action, body) => {
    const name = /\/(install|remove|deleteStored)/.exec(action)?.[1] as "install" | "remove" | "deleteStored";
    const answer = await actions[name](event(body) as never);
    return "status" in answer
      ? { type: "failure", status: answer.status, data: { ...answer.data } }
      : { type: "success", status: 200, data: answer };
  };
  browser.apply = async (result) => {
    form = result.data;
    await view.rerender({ form } as never);
  };
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  accounts.pluginData.mockResolvedValue({ ok: true, stored: [], more: false, next: null });
  accounts.confirmMethods.mockResolvedValue({ ok: false, code: "security.unavailable" });
});

test("a plugin that is removed leaves the page, which says so", async () => {
  listed([held(true)]);
  await open();
  accounts.removePlugin.mockImplementation(() => {
    listed([hello]);
    return Promise.resolve({ ok: true });
  });
  await press("Remove Hello");
  await screen.findByText("Removed.");
  expect(accounts.removePlugin).toHaveBeenCalledExactlyOnceWith("t", "hello", expect.anything());
  expect(screen.queryByRole("button", { name: /Remove|removing/ })).not.toBeInTheDocument();
});

test("a removal that did not finish says so, offers to try again, and no longer offers to save permissions", async () => {
  listed([held(true)]);
  await open();
  accounts.removePlugin.mockImplementation(() => {
    listed([held(false)]);
    return Promise.resolve(NOT_REMOVED);
  });
  await press("Remove Hello");
  await screen.findByText(messageOf("plugins.not_removed"));
  expect(screen.getByText(/Removing Hello has not finished/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save permissions" })).not.toBeInTheDocument();
  await press("Try removing Hello again");
  await waitFor(() => expect(accounts.removePlugin).toHaveBeenCalledTimes(2));
  expect(accounts.installPlugin).not.toHaveBeenCalled();
});

test("adding it again instead is a choice of its own, which backend is told of", async () => {
  listed([held(false)]);
  await open();
  accounts.installPlugin.mockResolvedValue({ ok: true });
  const instead = screen.getByText("Add Hello again instead").closest("details") as HTMLDetailsElement;
  expect(instead.open).toBe(false);
  await fireEvent.click(within(instead).getByRole("button", { name: "Add Hello", hidden: true }));
  await screen.findByText(/^Added\./);
  expect(accounts.installPlugin).toHaveBeenCalledExactlyOnceWith(
    "t",
    "hello",
    [READ],
    AUTHOR,
    { again: true },
    expect.anything(),
  );
});

test("adding it again starts from what the member allowed before: what they declined, or never saw, is not ticked", async () => {
  const NOTIFY = "sh.unset.plugin.notify";
  const asksMore = [...hello.operations, { id: NOTIFY, consent: "Send you notices" }];
  listed([{ ...held(false), operations: asksMore }]);
  await open();
  const box = (name: string) => screen.getByRole("checkbox", { name, hidden: true });
  expect(box("Read your profile")).toBeChecked();
  expect(box("Send you notices")).not.toBeChecked();
  // Nothing to save here, so the page does not ask for it.
  expect(screen.queryByText(/you have not allowed/)).not.toBeInTheDocument();
  accounts.installPlugin.mockResolvedValue({ ok: true });
  await fireEvent.click(screen.getByRole("button", { name: "Add Hello", hidden: true }));
  await screen.findByText(/^Added\./);
  expect(accounts.installPlugin).toHaveBeenCalledExactlyOnceWith(
    "t",
    "hello",
    [READ],
    AUTHOR,
    { again: true },
    expect.anything(),
  );
});

test("one switched off for everyone whose removal did not finish can only be removed", async () => {
  listed([{ ...held(false), switchedOff: true }]);
  await open();
  expect(screen.getAllByRole("button", { hidden: true }).map((button) => button.textContent.trim())).toEqual([
    "Try removing Hello again",
  ]);
});

test("permissions saved from a page opened before the removal are refused, and the page then shows it unfinished", async () => {
  listed([held(true)]);
  await open();
  listed([held(false)]);
  accounts.installPlugin.mockResolvedValue({ ok: false, code: "plugins.removal_unfinished" });
  await press("Save permissions");
  await screen.findByText(messageOf("plugins.removal_unfinished"));
  expect(accounts.installPlugin).toHaveBeenCalledExactlyOnceWith(
    "t",
    "hello",
    [READ],
    AUTHOR,
    { again: false },
    expect.anything(),
  );
  expect(screen.getByRole("button", { name: "Try removing Hello again" })).toBeInTheDocument();
});

describe("the question what happens to what a plugin stored before", () => {
  const KEPT = { ok: false, code: "plugins.values_kept" };
  const box = (name = "Read your profile") => screen.getByRole("checkbox", { name, hidden: true });
  /** Asked while adding `offered` with its first permission not ticked. */
  const asked = async (offered: object) => {
    listed([offered]);
    await open();
    accounts.installPlugin.mockResolvedValue(KEPT);
    await fireEvent.click(box());
    await fireEvent.click(screen.getByRole("button", { name: "Add Hello", hidden: true }));
    await screen.findByRole("button", { name: "Add and give it back" });
    expect(box()).not.toBeChecked();
  };

  test.each([
    ["absent", hello],
    ["not all removed", held(false)],
  ])("is not asked for another author's plugin of that name, nor are the ticks kept: %s", async (_how, offered) => {
    await asked(offered);
    listed([{ ...hello, author: "did:web:other.example" }]);
    await browser.refresh();
    expect(screen.queryByRole("button", { name: /give it back|Delete it/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/stored something for you before. It can/)).not.toBeInTheDocument();
    expect(box()).toBeChecked();
    expect(screen.getByRole("button", { name: "Add Hello" })).toBeEnabled();
  });

  test("offers no way to add the plugin once it is switched off for everyone", async () => {
    await asked(hello);
    listed([{ ...hello, switchedOff: true }]);
    await browser.refresh();
    expect(screen.queryByRole("button", { name: /give it back|Delete it/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Hello" })).toBeDisabled();
  });

  test("stays, with the ticks, while the plugin is the one it was asked for", async () => {
    const NOTIFY = "sh.unset.plugin.notify";
    await asked({ ...hello, operations: [...hello.operations, { id: NOTIFY, consent: "Send you notices" }] });
    await browser.refresh();
    expect(box()).not.toBeChecked();
    expect(box("Send you notices")).toBeChecked();
    accounts.installPlugin.mockResolvedValue({ ok: true });
    await press("Add and give it back");
    await screen.findByText(/^Added\./);
    const kept = { again: false, kept: "use" };
    expect(accounts.installPlugin).toHaveBeenLastCalledWith("t", "hello", [NOTIFY], AUTHOR, kept, expect.anything());
  });
});

describe("permissions that answer unavailable", () => {
  const NOTIFY = "sh.unset.plugin.notify";
  const allowing = (operations: string[]) => ({
    ...held(true),
    operations: [...hello.operations, { id: NOTIFY, consent: "Send you notices" }],
    installation: { ...held(true).installation, operations },
  });
  const UNAVAILABLE = { ok: false, code: "plugins.unavailable" };
  const box = () => screen.getByRole("checkbox", { name: "Send you notices" });

  beforeEach(() => listed([allowing([READ, NOTIFY])]));

  test("are shown as stored when only the clean-up after them failed, with the error, and are sent once", async () => {
    await open();
    accounts.installPlugin.mockImplementation(() => {
      listed([allowing([READ])]);
      return Promise.resolve(UNAVAILABLE);
    });
    await fireEvent.click(box());
    await press("Save permissions");
    await screen.findByText(messageOf("plugins.unavailable"));
    expect(screen.getByText(/asks for 1 permission you have not allowed/)).toBeInTheDocument();
    expect(box()).not.toBeChecked();
    expect(accounts.installPlugin).toHaveBeenCalledOnce();
  });

  test("are not shown as stored when nothing was, and what the member ticked stays to be sent again", async () => {
    await open();
    accounts.installPlugin.mockResolvedValue(UNAVAILABLE);
    await fireEvent.click(box());
    await press("Save permissions");
    await screen.findByText(messageOf("plugins.unavailable"));
    expect(accounts.plugins).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/you have not allowed/)).not.toBeInTheDocument();
    expect(box()).not.toBeChecked();
    expect(accounts.installPlugin).toHaveBeenCalledOnce();
  });
});

test("a removal that failed after the plugin was switched off shows it unfinished, with the error", async () => {
  listed([held(true)]);
  await open();
  accounts.removePlugin.mockImplementation(() => {
    listed([held(false)]);
    return Promise.resolve({ ok: false, code: "plugins.unavailable" });
  });
  await press("Remove Hello");
  await screen.findByText(messageOf("plugins.unavailable"));
  expect(screen.getByRole("button", { name: "Try removing Hello again" })).toBeInTheDocument();
  expect(accounts.removePlugin).toHaveBeenCalledOnce();
});

test("a plugin no longer offered is removed, or says that did not finish", async () => {
  const notes = { name: "notes", author: AUTHOR };
  listed([], [{ ...notes, enabled: true }]);
  await open();
  accounts.removePlugin.mockImplementationOnce(() => {
    listed([], [{ ...notes, enabled: false }]);
    return Promise.resolve(NOT_REMOVED);
  });
  await press("Remove notes");
  await screen.findByText(messageOf("plugins.not_removed"));
  expect(screen.getByText(/Removing this plugin has not finished/)).toBeInTheDocument();
  accounts.removePlugin.mockImplementationOnce(() => {
    listed([]);
    return Promise.resolve({ ok: true });
  });
  await press("Try removing notes again");
  await screen.findByText("Removed.");
  expect(screen.queryByRole("button", { name: /notes/ })).not.toBeInTheDocument();
});

describe("deleting what a plugin stored", () => {
  const notes = { key: `notes:${AUTHOR}`, name: "notes", author: AUTHOR };
  const stores = (deleting: boolean) =>
    accounts.pluginData.mockResolvedValue({ ok: true, stored: [{ ...notes, deleting }], more: false, next: null });
  const UNAVAILABLE = { ok: false, code: "plugins.stored_unavailable" };

  beforeEach(() => {
    listed([]);
    stores(false);
  });

  test("that began and did not finish shows so at once, and offers to delete it again", async () => {
    await open();
    accounts.deletePluginData.mockImplementation(() => {
      stores(true);
      return Promise.resolve(UNAVAILABLE);
    });
    await press("Delete what notes stored");
    await screen.findByText(messageOf("plugins.stored_unavailable"));
    expect(screen.getByText("Not all of it is deleted yet.")).toBeInTheDocument();
    accounts.deletePluginData.mockImplementation(() => {
      accounts.pluginData.mockResolvedValue({ ok: true, stored: [], more: false, next: null });
      return Promise.resolve({ ok: true });
    });
    await press("Delete what notes stored, again");
    await screen.findByText("Deleted.");
    expect(accounts.deletePluginData).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: /notes/ })).not.toBeInTheDocument();
  });

  test("that never began is not shown as begun", async () => {
    await open();
    accounts.deletePluginData.mockResolvedValue(UNAVAILABLE);
    await press("Delete what notes stored");
    await screen.findByText(messageOf("plugins.stored_unavailable"));
    expect(accounts.pluginData).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Not all of it is deleted yet.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete what notes stored" })).toBeEnabled();
  });

  test("that fails while the list cannot be read either says both, and never that nothing is stored", async () => {
    await open();
    accounts.deletePluginData.mockImplementation(() => {
      accounts.pluginData.mockResolvedValue(UNAVAILABLE);
      return Promise.resolve(UNAVAILABLE);
    });
    await press("Delete what notes stored");
    await screen.findByText(messageOf("plugins.stored_unavailable"));
    expect(screen.getByText(/stored in your own account can't be read right now/)).toBeInTheDocument();
  });

  test("goes on in the next part of the list, also from one with nothing in it", async () => {
    accounts.pluginData.mockResolvedValue({ ok: true, stored: [], more: true, next: "feed:did:web:a.example" });
    await open();
    expect(accounts.pluginData).toHaveBeenLastCalledWith("t", null, expect.anything());
    expect(screen.getByText("Nothing is stored in this part.")).toBeInTheDocument();
    const next = screen.getByRole("link", { name: "Show the next part" }).getAttribute("href") ?? "";
    cleanup();

    stores(false);
    await open(next);
    expect(accounts.pluginData).toHaveBeenLastCalledWith("t", "feed:did:web:a.example", expect.anything());
    expect(screen.queryByRole("link", { name: "Show the next part" })).not.toBeInTheDocument();
    // Without a script the answer lands on the same part.
    const form = screen.getByRole("button", { name: "Delete what notes stored" }).closest("form");
    expect(form?.getAttribute("action")).toContain("&after=feed%3Adid%3Aweb%3Aa.example");
  });

  test("is listed from the start when the address names no key", async () => {
    await open("?after=a%20b");
    expect(accounts.pluginData).toHaveBeenLastCalledWith("t", null, expect.anything());
  });

  test("that was refused leaves the page as it is", async () => {
    await open();
    accounts.deletePluginData.mockResolvedValue({ ok: false, code: "plugins.forbidden" });
    await press("Delete what notes stored");
    await screen.findByText(messageOf("plugins.forbidden"));
    expect(accounts.pluginData).toHaveBeenCalledOnce();
  });
});
