// The plugin page: the frame takes its source only once the page is listening for the frame's messages, so a press in
// the plugin's UI cannot reach a page that is not listening yet.
import { render, screen, waitFor } from "@testing-library/svelte";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

// SvelteKit's own `deserialize` needs its started client, which a component test has not; what it answers is plain here.
vi.mock("$app/forms", () => ({
  enhance: () => ({}),
  deserialize: (text: string) => JSON.parse(text) as unknown,
  applyAction: vi.fn(),
}));
vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/plugins/hello?/settings") } }));

const base = {
  name: "hello",
  title: "Hello",
  ui: "a".repeat(64),
  at: null,
  settings: [],
  values: {},
  notAllowed: [],
  opened: "7/a.1",
};

test("the plugin's frame is sandboxed and takes its source once the page is listening", async () => {
  render(Page, {
    props: {
      data: base as never,
      params: { name: "hello" },
      form: null,
    },
  });
  const frame = screen.getByTitle("Hello plugin");
  expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  await waitFor(() => expect(frame).toHaveAttribute("src", expect.stringContaining("/frame/")));
});

test("the page says which permissions the plugin asks for that the member has not allowed", () => {
  const data = base;
  const asked = render(Page, {
    props: {
      data: { ...data, notAllowed: ["Send you notices"] } as never,
      params: { name: "hello" },
      form: null,
    },
  });
  expect(screen.getByText("Send you notices")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Review permissions" })).toHaveAttribute("href", "/settings/plugins");
  asked.unmount();
  render(Page, {
    props: { data: { ...data, notAllowed: [] } as never, params: { name: "hello" }, form: null },
  });
  expect(screen.queryByText(/not allowed/)).not.toBeInTheDocument();
});

test("the page draws the plugin's options from its manifest, with the member's values, as a plain form", () => {
  const settings = [
    { key: "digest", label: "Daily digest", description: "One notice a day.", kind: "toggle" },
    { key: "greeting", label: "Greeting", kind: "text", maxLength: 40 },
    { key: "tone", label: "Tone", kind: "choice", choices: ["Warm", "Plain"] },
  ];
  const withOptions = render(Page, {
    props: {
      data: { ...base, settings, values: { digest: true, greeting: "Hi", tone: "Plain" }, version: "7" } as never,
      params: { name: "hello" },
      form: { settingsSaved: true },
    },
  });
  expect(withOptions.container.querySelector("form")).toHaveAttribute("action", "?/settings");
  expect(withOptions.container.querySelector('input[name="version"]')).toHaveValue("7");
  expect(screen.getByRole("checkbox", { name: "Daily digest" })).toBeChecked();
  expect(screen.getByText("One notice a day.")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("Hi");
  expect(screen.getByRole("combobox", { name: "Tone" })).toHaveValue("Plain");
  expect(screen.getByText("Options saved.")).toBeInTheDocument();
  withOptions.unmount();
  const none = render(Page, { props: { data: base as never, params: { name: "hello" }, form: null } });
  expect(none.container.querySelector('form[action="?/settings"]')).toBeNull();
});

test("options that failed to load say so with Try again, and the frame still loads", () => {
  render(Page, {
    props: { data: { ...base, settings: null } as never, params: { name: "hello" }, form: null },
  });
  expect(screen.getByText("This plugin's options couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Try again/ })).toHaveAttribute("href", "/plugins/hello");
  expect(screen.getByTitle("Hello plugin")).toHaveAttribute("sandbox", "allow-scripts");
});

test("a run the page asks for names what it was opened with, and the member is asked to reload once that changed", async () => {
  const sent: FormData[] = [];
  vi.stubGlobal("fetch", (_url: string, init: { body: FormData }) => {
    sent.push(init.body);
    const data = { error: "This plugin changed.", changed: true };
    return Promise.resolve(Response.json({ type: "failure", status: 409, data }));
  });
  render(Page, { props: { data: base as never, params: { name: "hello" }, form: null } });
  const frame = screen.getByTitle<HTMLIFrameElement>("Hello plugin");
  let port: MessagePort | undefined;
  const { contentWindow } = frame;
  if (contentWindow === null) throw new Error("no frame");
  contentWindow.postMessage = ((_message: unknown, _origin: string, [given]: MessagePort[]) => {
    port = given;
  }) as typeof contentWindow.postMessage;
  frame.dispatchEvent(new Event("load"));
  const answered = new Promise((resolve) => {
    if (port !== undefined) port.onmessage = ({ data }: MessageEvent) => resolve(data);
  });
  expect(screen.queryByRole("button", { name: "Reload page" })).toBeNull();
  port?.postMessage({ type: "invoke", id: 1, input: { action: "get" } });
  expect(await answered).toEqual({ type: "result", id: 1, outcome: { ok: false, error: "unavailable" } });
  expect(sent.map((form) => [form.get("opened"), form.get("input")])).toEqual([["7/a.1", '{"action":"get"}']]);
  expect(await screen.findByRole("button", { name: "Reload page" })).toBeInTheDocument();
  expect(screen.getByText("This plugin changed.")).toBeInTheDocument();
  port?.close();
  vi.unstubAllGlobals();
});
