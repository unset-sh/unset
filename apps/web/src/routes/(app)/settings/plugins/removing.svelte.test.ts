// Removing a plugin from Settings › Plugins, each form sent to the page's own actions: only what backend answers is made up.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { beforeEach, expect, test, vi } from "vitest";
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
vi.mock("$app/navigation", () => ({ refreshAll: () => browser.refresh() }));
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
      await done?.({ result, update: () => browser.apply(result) } as never);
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

const event = (body?: FormData) => ({
  locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5_000) },
  cookies: {},
  request: new Request("https://unset.test/settings/plugins", { method: "POST", ...(body && { body }) }),
});
const open = async () => {
  let form: unknown = null;
  const props = async () => ({ data: await load(event() as never), params: {}, form }) as never;
  const view = render(Page, { props: await props() });
  browser.refresh = async () => view.rerender(await props());
  browser.send = async (action, body) => {
    const name = /\/(install|remove)/.exec(action)?.[1] as "install" | "remove";
    const answer = await actions[name](event(body) as never);
    return "status" in answer
      ? { type: "failure", status: answer.status, data: { ...answer.data } }
      : { type: "success", status: 200, data: answer };
  };
  browser.apply = async (result) => {
    form = result.data;
    await view.rerender(result.type === "success" ? await props() : ({ form } as never));
  };
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.resetAllMocks();
  accounts.pluginData.mockResolvedValue({ ok: true, stored: [], more: false });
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
