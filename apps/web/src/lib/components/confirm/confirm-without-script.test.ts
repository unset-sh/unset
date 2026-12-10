// confirm-without-script.svelte as the server renders it: plain forms to the page's own code actions, one per way the
// member has, and the answer of the last one.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import ConfirmWithoutScript from "./confirm-without-script.svelte";

const all = { passkeys: 1, authenticator: true, backupCodes: 3, email: "me@example.invalid" };
const then = "Then delete.";

test("each way to confirm is a plain form posting to the page's code actions", () => {
  const { body } = render(ConfirmWithoutScript, { props: { methods: all, answer: {}, then } });
  expect(body).toContain('action="?/confirmCodeSend"');
  expect(body.match(/action="\?\/codeCheck"/g)).toHaveLength(3);
  for (const method of ["authenticator", "email", "backup"]) expect(body).toContain(`value="${method}"`);
  expect(body).not.toContain("<script");
});

test("only a passkey: the member is told it needs script, and no code form shows", () => {
  const { body } = render(ConfirmWithoutScript, {
    props: { methods: { passkeys: 1, authenticator: false, backupCodes: 0, email: null }, answer: {}, then },
  });
  expect(body).toContain("needs JavaScript");
  expect(body).not.toContain("?/codeCheck");
  expect(body).not.toContain("?/confirmCodeSend");
});

test("only a passkey, on the deletion page: a code to the sign-in server's address instead", () => {
  const only = { passkeys: 1, authenticator: false, backupCodes: 0, email: null };
  const { body } = render(ConfirmWithoutScript, { props: { methods: only, answer: {}, then, deletionCode: true } });
  expect(body).toContain('action="?/deletionCodeSend"');
  expect(body).toContain('action="?/deletionCodeCheck"');
  expect(body).not.toContain("?/codeCheck");
  const sent = render(ConfirmWithoutScript, {
    props: { methods: only, answer: { sent: true }, then, deletionCode: true },
  }).body;
  expect(sent).toContain("on its way to the email your sign-in server has confirmed");
  const withApp = render(ConfirmWithoutScript, { props: { methods: all, answer: {}, then, deletionCode: true } }).body;
  expect(withApp).not.toContain("?/deletionCode");
});

test("the last answer is shown: sent, refused, then confirmed", () => {
  expect(render(ConfirmWithoutScript, { props: { methods: all, answer: { sent: true }, then } }).body).toContain(
    "on its way to me@example.invalid",
  );
  expect(
    render(ConfirmWithoutScript, { props: { methods: all, answer: { error: "That code didn't work." }, then } }).body,
  ).toMatch(/That code didn(&#39;|')t work\./);
  const confirmed = render(ConfirmWithoutScript, { props: { methods: all, answer: { checked: true }, then } }).body;
  expect(confirmed).toContain("Confirmed for the next five minutes. Then delete.");
  expect(confirmed).not.toContain("?/codeCheck");
});
