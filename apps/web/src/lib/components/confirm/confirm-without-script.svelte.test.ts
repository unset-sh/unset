// confirm-without-script.svelte rendered: plain forms to the page's own code actions, one per way the
// member has, and the answer of the last one.
import { render, screen } from "@testing-library/svelte";
import { expect, test } from "vitest";
import ConfirmWithoutScript from "./confirm-without-script.svelte";

const all = { passkeys: 1, authenticator: true, backupCodes: 3, email: "me@example.invalid" };
const then = "Then delete.";

test("each way to confirm is a plain form posting to the page's code actions", () => {
  const { container } = render(ConfirmWithoutScript, { props: { methods: all, answer: {}, then } });
  expect(screen.getByRole("button", { name: "Email me a code" }).closest("form")).toHaveAttribute(
    "action",
    "?/confirmCodeSend",
  );
  expect(container.querySelectorAll('form[action="?/codeCheck"]')).toHaveLength(3);
  for (const method of ["authenticator", "email", "backup"])
    expect(container.querySelector(`input[name="method"][value="${method}"]`)).toBeInTheDocument();
});

test("only a passkey: the member is told it needs script, and no code form shows", () => {
  const { container } = render(ConfirmWithoutScript, {
    props: { methods: { passkeys: 1, authenticator: false, backupCodes: 0, email: null }, answer: {}, then },
  });
  expect(screen.getByText(/needs JavaScript/)).toBeInTheDocument();
  expect(container.querySelector('[action="?/codeCheck"]')).toBeNull();
  expect(container.querySelector('[action="?/confirmCodeSend"]')).toBeNull();
});

test("the last answer is shown: sent, refused, then confirmed", () => {
  const sent = render(ConfirmWithoutScript, { props: { methods: all, answer: { sent: true }, then } });
  expect(screen.getByRole("status")).toHaveTextContent("on its way to me@example.invalid");
  sent.unmount();
  const refused = render(ConfirmWithoutScript, {
    props: { methods: all, answer: { error: "That code didn't work." }, then },
  });
  expect(screen.getByText("That code didn't work.")).toBeInTheDocument();
  refused.unmount();
  const confirmed = render(ConfirmWithoutScript, { props: { methods: all, answer: { checked: true }, then } });
  expect(screen.getByRole("status")).toHaveTextContent("Confirmed for the next five minutes. Then delete.");
  expect(confirmed.container.querySelector('[action="?/codeCheck"]')).toBeNull();
});

test("a code entered to delete the account says so to the API, and no other does", () => {
  const purposes = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLFormElement>('form[action^="?/codeCheck"]')].map((form) =>
      new FormData(form).get("purpose"),
    );
  const deleting = render(ConfirmWithoutScript, {
    props: { methods: all, answer: {}, then, purpose: "account_deletion" },
  });
  expect(new Set(purposes(deleting.container))).toEqual(new Set(["account_deletion"]));
  deleting.unmount();
  const { container } = render(ConfirmWithoutScript, { props: { methods: all, answer: {}, then } });
  expect(new Set(purposes(container))).toEqual(new Set([null]));
});
