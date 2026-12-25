import { fireEvent, render, screen, within } from "@testing-library/svelte";
import { settled } from "svelte";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/account") } }));

/** Every answer of the server's to a form of this page is `answer`; `sent` is what the page sent. */
const server = vi.hoisted(() => ({
  sent: [] as FormData[],
  answer: {},
  refreshAll: vi.fn<() => Promise<void>>(),
}));
vi.mock("$app/navigation", () => ({ refreshAll: server.refreshAll }));
vi.mock("$app/forms", () => ({
  deserialize: JSON.parse,
  enhance: (form: HTMLFormElement, submit: import("$app/forms").SubmitFunction = () => undefined) => {
    const send = async (event: SubmitEvent) => {
      event.preventDefault();
      const formData = new FormData(form);
      let cancelled = false;
      const done = await submit({ formData, cancel: () => (cancelled = true), submitter: event.submitter } as never);
      if (cancelled) return;
      server.sent.push(formData);
      await done?.({ result: server.answer, update: () => Promise.resolve() } as never);
    };
    const listener = (event: SubmitEvent) => void send(event);
    form.addEventListener("submit", listener);
    return { destroy: () => form.removeEventListener("submit", listener) };
  },
}));
beforeEach(() => {
  server.sent = [];
});

type Props = Parameters<typeof Page>[1];
const data = {
  account: null,
  confirm: null,
  server: null,
  trust: null,
  deletion: null,
  now: "2026-12-14T23:00:00.000Z",
  exportError: null,
  exportStepUp: false,
  exportSignInAgain: false,
};

test("account details that failed to load say so with Try again", () => {
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(screen.getByText("Your account details couldn't be loaded")).toBeInTheDocument();
  const again = screen.getAllByRole("link", { name: /Try again/ });
  expect(again.map((link) => link.getAttribute("href"))).toContain("/settings/account");
});

const confirm = { passkeys: 0, authenticator: false, email: "m•••@example.com", backupCodes: 0 };
const askedToConfirm = {
  ...data,
  account: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "member.test" },
  confirm,
  exportError: "Confirm it's you, then download your data again.",
  exportStepUp: true,
};
test("a download that asks for a confirmation says so, and the page leaves the code forms to its script", () => {
  const { container, unmount } = render(Page, { props: { data: askedToConfirm, form: null } as unknown as Props });
  expect(screen.getByText("Confirm it's you, then download your data again.")).toBeInTheDocument();
  expect(container.querySelector('form[action^="?/confirmCodeSend"]')).toBeNull();
  unmount();
  render(Page, { props: { data, form: null } as unknown as Props });
  expect(document.querySelector('form[action^="?/confirmCodeSend"]')).toBeNull();
});

/** What the page asks of the server by script, and each form it sends by itself or for a click. */
function watched() {
  const posted: string[] = [];
  vi.stubGlobal("fetch", (address: string) => {
    posted.push(address);
    return Promise.resolve(new Response('{"type":"success","status":200,"data":{}}'));
  });
  const submitted: (string | null)[] = [];
  const listener = (event: SubmitEvent) => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    submitted.push((event.target as HTMLFormElement).getAttribute("action"));
  };
  window.addEventListener("submit", listener);
  onTestFinished(() => {
    window.removeEventListener("submit", listener);
    vi.unstubAllGlobals();
  });
  return { posted, submitted };
}
const EXPORT = "/settings/account/export";
const showAsked = (methods: object) =>
  render(Page, {
    props: {
      data: { ...askedToConfirm, confirm: methods },
      form: null,
    } as unknown as Props,
  });

test("opened to be confirmed, again and again, the page starts nothing by itself", async () => {
  const { posted, submitted } = watched();
  for (const methods of [confirm, { ...confirm, passkeys: 1, email: null }]) {
    const { unmount } = showAsked(methods);
    await settled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm it's you" })).toBeEnabled();
    unmount();
  }
  expect([posted, submitted]).toEqual([[], []]);
});

test("once confirmed, the page says so and waits for the member to press Download", async () => {
  const { posted, submitted } = watched();
  showAsked(confirm);
  await fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
  const dialog = await screen.findByRole("dialog");
  await fireEvent.click(within(dialog).getByRole("button", { name: "Email me a code" }));
  await fireEvent.input(await within(dialog).findByLabelText("Security code"), {
    target: { value: "123456" },
  });
  await fireEvent.click(within(dialog).getByRole("button", { name: "Verify code" }));
  expect(await screen.findByText(/^Confirmed for the next five minutes\./)).toHaveAttribute("role", "status");
  expect(screen.queryByText("Confirm it's you, then download your data again.")).not.toBeInTheDocument();
  expect([posted, submitted]).toEqual([["?/confirmCodeSend", "?/codeCheck"], []]);
  await fireEvent.click(screen.getByRole("button", { name: /Download your unset data/ }));
  expect(submitted).toEqual([EXPORT]);
});

test("closing the question confirms nothing, says so and does not ask again", async () => {
  const { posted, submitted } = watched();
  showAsked(confirm);
  await fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
  await fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
  expect(await screen.findByText("Nothing was confirmed. Try again when you're ready.")).toBeInTheDocument();
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByText(/Confirmed for the next five minutes/)).not.toBeInTheDocument();
  expect([posted, submitted]).toEqual([[], []]);
});

test("where no question can be shown, the page says why and confirms nothing", async () => {
  const { posted, submitted } = watched();
  showAsked({ ...confirm, passkeys: 1, email: null });
  await fireEvent.click(screen.getByRole("button", { name: "Confirm it's you" }));
  expect(await screen.findByText(/needs JavaScript and a browser that supports passkeys/)).toBeInTheDocument();
  expect(screen.queryByText(/Confirmed for the next five minutes/)).not.toBeInTheDocument();
  expect([posted, submitted]).toEqual([[], []]);
});

test("the download's confirmation is not asked again once the page is told it was checked", () => {
  render(Page, { props: { data: askedToConfirm, form: { checked: true } } as unknown as Props });
  expect(screen.queryByText("Confirm it's you, then download your data again.")).not.toBeInTheDocument();
});

const deletion = {
  request: null,
  begun: null,
  waitS: 72 * 60 * 60,
  windowS: 7 * 24 * 60 * 60,
  deleted: ["Your notifications", "unset's permission to use your account"],
  kept: ["Your main account, handle and password, with your account provider"],
};
const methods = {
  passkeys: 1,
  authenticator: false,
  backupCodes: 0,
  email: null,
};
const account = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "me.test" };
const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));

test("today's use of a new member's allowances says so when it is unknown, instead of a number", () => {
  const trust = {
    limited: true,
    reason: "new",
    waysNeeded: 2,
    ways: { strongSignIn: false, networkHistory: false, friend: false, filledPage: false },
    today: { follow: { used: 0, limit: 20 }, friend: { used: null, limit: 10 }, upload: { used: 4, limit: 20 } },
  };
  render(Page, { props: { data: { ...data, account, trust }, form: null } as unknown as Props });
  const shown = screen.getAllByRole("listitem").map((item) => item.textContent?.trim());
  expect(shown).toEqual(
    expect.arrayContaining([
      "Follows today: 0 of 20",
      "Friend requests today: unknown right now (up to 10 a day)",
      "Picture uploads today: 4 of 20",
    ]),
  );
});

test("before asking, the deletion request says when deletion becomes possible, when it lapses, and what goes and stays", () => {
  render(Page, {
    props: {
      data: { ...data, account, confirm: methods, deletion },
      form: null,
    } as unknown as Props,
  });
  expect(screen.getByText("Can't confirm it's you?")).toBeInTheDocument();
  expect(screen.getAllByText(when("2026-12-17T23:00:00.000Z"), { exact: false }).length).toBeGreaterThan(0);
  expect(screen.getAllByText(when("2026-12-24T23:00:00.000Z"), { exact: false }).length).toBeGreaterThan(0);
  expect(screen.getByText("Your notifications")).toBeInTheDocument();
  expect(screen.getByText("Your main account, handle and password, with your account provider")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Request deletion/ }).closest("form")).toHaveAttribute(
    "action",
    "?/requestDeletion",
  );
});

test("a pending request shows its times and a cancel button", () => {
  const request = {
    id: "r1",
    requestedAt: "2026-12-10T08:00:00.000Z",
    deletableFrom: "2026-12-13T08:00:00.000Z",
    expiresAt: "2026-12-20T08:00:00.000Z",
  };
  render(Page, {
    props: {
      data: { ...data, account, confirm: methods, deletion: { ...deletion, request } },
      form: null,
    } as unknown as Props,
  });
  expect(screen.getByText("Deletion requested")).toBeInTheDocument();
  expect(screen.getAllByText(when(request.deletableFrom), { exact: false }).length).toBeGreaterThan(0);
  expect(screen.getAllByText(when(request.expiresAt), { exact: false }).length).toBeGreaterThan(0);
  const form = screen.getByRole("button", { name: /Cancel the deletion request/ }).closest("form");
  expect(form).toHaveAttribute("action", "?/cancelDeletion");
  expect(form?.querySelector('input[name="request"]')).toHaveValue("r1");
  expect(screen.queryByText("Can't confirm it's you?")).not.toBeInTheDocument();
});

const showBegun = (signInUntil: string | null, request: unknown = null) =>
  render(Page, {
    props: {
      data: {
        ...data,
        account,
        confirm: methods,
        deletion: { ...deletion, request, begun: { at: "2026-12-13T08:00:00.000Z", signInUntil } },
      },
      form: null,
    } as unknown as Props,
  });

test("a deletion that has begun offers no cancel, says the account is active, and until when a sign-in finishes it", () => {
  const until = "2027-01-12T08:00:00.000Z";
  showBegun(until);
  const begun = screen.getByRole("region", { name: "Deletion begun" });
  expect(begun).toHaveTextContent("Your unset account itself is still active");
  expect(begun).toHaveTextContent("only you can");
  expect(begun).toHaveTextContent("sign out, sign in again and delete your account below within ten minutes");
  expect(begun).toHaveTextContent(when(until));
  expect(begun).toHaveTextContent("unset finishes without you");
  expect(screen.queryByRole("button", { name: /Cancel the deletion request/ })).not.toBeInTheDocument();
  expect(screen.queryByText("Can't confirm it's you?")).not.toBeInTheDocument();
});

test("once a sign-in alone no longer finishes it, it asks to confirm, or to ask for deletion again", () => {
  showBegun(null);
  const begun = screen.getByRole("region", { name: "Deletion begun" });
  expect(begun).toHaveTextContent("delete your account below and confirm it's you");
  expect(begun).not.toHaveTextContent("sign in again");
  expect(screen.getByText("Can't confirm it's you?")).toBeInTheDocument();
});

test("a request made for one that has begun can be cancelled beside it", () => {
  showBegun(null, {
    id: "r2",
    requestedAt: "2026-12-14T08:00:00.000Z",
    deletableFrom: "2026-12-17T08:00:00.000Z",
    expiresAt: "2026-12-24T08:00:00.000Z",
  });
  expect(screen.getByRole("region", { name: "Deletion begun" })).toBeInTheDocument();
  const asked = screen.getByRole("region", { name: "Deletion requested" });
  expect(within(asked).getByRole("button", { name: /Cancel the deletion request/ })).toBeInTheDocument();
  expect(asked).not.toHaveTextContent("nothing is deleted");
});

test("one that has begun takes the records too, unless the member chooses to leave the rest", async () => {
  const { container } = showBegun(null);
  const sent = () => new FormData(container.querySelector<HTMLFormElement>('form[action^="?/delete"]') ?? undefined);
  const dialogText = async () => {
    await fireEvent.click(screen.getByRole("button", { name: "Delete my unset account" }));
    const dialog = await screen.findByRole("alertdialog");
    const text = dialog.textContent;
    await fireEvent.click(within(dialog).getByRole("button", { name: "Keep my account" }));
    return text;
  };
  await fireEvent.input(screen.getByLabelText(/To confirm, type/), { target: { value: account.handle } });
  const leave = screen.getByRole("checkbox", { name: "Leave the rest of what unset saved in my account" });
  expect(leave).not.toBeChecked();
  expect(sent().get("records")).toBeNull();
  expect(await dialogText()).toContain("so do your page, cards, pictures, follows and friends");
  await fireEvent.click(leave);
  expect(sent().get("records")).toBe("keep");
  expect(await dialogText()).toContain("What isn't deleted yet");
  expect(screen.getByText(/those not deleted yet stay in your account/)).toBeInTheDocument();
});

test("a page from before a deletion began says what it knew, is told how it is, and asks again", async () => {
  const props = (begun: object | null) =>
    ({
      data: { ...data, account, confirm: methods, deletion: { ...deletion, begun } },
      form: null,
    }) as unknown as Props;
  const view = render(Page, { props: props(null) });
  server.answer = { type: "failure", status: 409, data: { changed: true, stepUp: false } };
  server.refreshAll.mockImplementation(() =>
    view.rerender(props({ at: "2026-12-14T22:59:00.000Z", signInUntil: null })),
  );
  const typed = () => screen.getByLabelText(/To confirm, type/);
  const button = () => screen.getByRole("button", { name: "Delete my unset account" });
  await fireEvent.input(typed(), { target: { value: account.handle } });
  await fireEvent.click(button());
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent("Your page, cards and pictures stay with your account provider.");
  await fireEvent.click(within(dialog).getByRole("button", { name: "Delete for good" }));
  expect(await screen.findByRole("region", { name: "Deletion begun" })).toBeInTheDocument();
  expect(server.sent.map((sent) => [...sent.keys(), sent.get("begun")])).toEqual([["begun", "confirm", "no"]]);
  expect(typed()).toHaveValue("");
  expect(button()).toBeDisabled();
  await fireEvent.input(typed(), { target: { value: account.handle } });
  await fireEvent.click(button());
  const again = await screen.findByRole("alertdialog");
  expect(again).toHaveTextContent("so do your page, cards, pictures, follows and friends");
  await fireEvent.click(within(again).getByRole("button", { name: "Delete for good" }));
  await vi.waitFor(() => expect(server.sent.map((sent) => sent.get("begun"))).toEqual(["no", "yes"]));
});

test("a page that could not read whether one has begun claims nothing about it", async () => {
  const { container } = render(Page, {
    props: { data: { ...data, account, confirm: methods }, form: null } as unknown as Props,
  });
  expect(container.querySelector('input[name="begun"]')).toBeNull();
  await fireEvent.input(screen.getByLabelText(/To confirm, type/), { target: { value: account.handle } });
  await fireEvent.click(screen.getByRole("button", { name: "Delete my unset account" }));
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("unless deleting them has already begun");
});

test("a member with no way to confirm is not offered a request: they can delete after signing in", () => {
  const none = {
    passkeys: 0,
    authenticator: false,
    backupCodes: 0,
    email: null,
  };
  const { container } = render(Page, {
    props: {
      data: { ...data, account, confirm: none, deletion },
      form: null,
    } as unknown as Props,
  });
  expect(container.querySelector('form[action="?/requestDeletion"]')).toBeNull();
});

test("before deleting, the dialog says that this browser's other tabs close too", async () => {
  render(Page, { props: { data: { ...data, account, confirm, deletion }, form: null } as unknown as Props });
  await fireEvent.input(screen.getByLabelText(/To confirm, type/), { target: { value: account.handle } });
  await fireEvent.click(screen.getByRole("button", { name: "Delete my unset account" }));
  const dialog = await screen.findByRole("alertdialog", { name: "Delete your unset account for good?" });
  expect(
    within(dialog).getByText(/Signs out every tab of this browser. Unsaved changes in other tabs are lost./),
  ).toBeVisible();
});
