// Which ways the confirm dialog offers: only those the action takes, and why a code by email is missing.
import { render, screen } from "@testing-library/svelte";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import ConfirmDialog from "./confirm-dialog.svelte";

// SvelteKit's own `deserialize` needs its started client, which a component test has not; what it answers is plain here.
vi.mock("$app/forms", () => ({ deserialize: (text: string) => JSON.parse(text) as unknown }));

const NOT_BY_EMAIL = "A code by email isn't enough";
const everything = { passkeys: 1, authenticator: true, backupCodes: 3, email: "me@example.com" };
const offered = () =>
  screen
    .getAllByRole("button")
    .map((button) => button.textContent.trim())
    .filter((name) => name !== "Close");

afterEach(() => vi.unstubAllGlobals());

test("an action that takes any confirmation offers every way the member has", async () => {
  const view = render(ConfirmDialog, { props: { methods: everything } });
  void view.component.ask();
  const dialog = await screen.findByRole("dialog");
  expect(offered()).toEqual(["Use a passkey", "Use your authenticator app", "Email me a code", "Use a backup code"]);
  expect(dialog).not.toHaveTextContent(NOT_BY_EMAIL);
});

test("a change to the ways to confirm offers no code by email, and says why", async () => {
  const view = render(ConfirmDialog, { props: { methods: everything } });
  void view.component.ask("strong");
  const dialog = await screen.findByRole("dialog");
  expect(offered()).toEqual(["Use a passkey", "Use your authenticator app", "Use a backup code"]);
  expect(dialog).toHaveTextContent(NOT_BY_EMAIL);
});

test("one who has no email for codes is told nothing of it", async () => {
  const view = render(ConfirmDialog, { props: { methods: { ...everything, email: null } } });
  void view.component.ask("strong");
  expect(await screen.findByRole("dialog")).not.toHaveTextContent(NOT_BY_EMAIL);
});

test("with a passkey and an email, a change asks for the passkey at once, and says why when it was not used", async () => {
  vi.stubGlobal(
    "PublicKeyCredential",
    Object.assign(() => undefined, { parseRequestOptionsFromJSON: () => ({}) }),
  );
  vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
  const methods = { passkeys: 1, authenticator: false, backupCodes: 0, email: "me@example.com" };
  const view = render(ConfirmDialog, { props: { methods } });
  const answer = view.component.ask("strong");
  const dialog = await screen.findByRole("dialog");
  expect(offered()).toEqual(["Use your passkey"]);
  expect(dialog).toHaveTextContent(NOT_BY_EMAIL);
  await userEvent.setup().keyboard("{Escape}");
  expect(await answer).toContain("Nothing was confirmed");
});

test("a confirmation to delete the account says so in each step, and to the API", async () => {
  const sent: FormData[] = [];
  vi.stubGlobal("fetch", async (_url: string, { body }: { body: FormData }) => {
    sent.push(body);
    return new Response(JSON.stringify({ type: "success", status: 200, data: { checked: true } }));
  });
  const user = userEvent.setup();
  const view = render(ConfirmDialog, { props: { methods: everything } });
  const answer = view.component.ask("any", "account_deletion");
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("Choose how to confirm that you want to delete your unset account.");
  await user.click(screen.getByRole("button", { name: "Use your authenticator app" }));
  expect(dialog).toHaveTextContent("This confirms that you want to delete your unset account.");
  await user.type(screen.getByRole("textbox"), "123456");
  await user.click(screen.getByRole("button", { name: "Verify code" }));
  expect(await answer).toBeNull();
  // Another action asked for next is not taken for this one.
  const other = view.component.ask();
  await user.click(await screen.findByRole("button", { name: "Use your authenticator app" }));
  expect(screen.getByRole("dialog")).not.toHaveTextContent("delete your unset account");
  await user.type(screen.getByRole("textbox"), "123456");
  await user.click(screen.getByRole("button", { name: "Verify code" }));
  expect(await other).toBeNull();
  expect(sent.map((form) => form.get("purpose"))).toEqual(["account_deletion", null]);
});
