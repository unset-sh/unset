// confirm-without-script.svelte as the server renders it: plain forms with no script.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import ConfirmWithoutScript from "./confirm-without-script.svelte";

vi.mock("$app/state", () => ({ page: {} }));

const all = { passkeys: 1, authenticator: true, backupCodes: 3, email: "me@example.invalid" };
const then = "Then delete.";

test("each way to confirm is a plain form posting to the page's code actions", () => {
  const { body } = render(ConfirmWithoutScript, { props: { methods: all, answer: {}, then } });
  expect(body).toContain('action="?/confirmCodeSend"');
  expect(body.match(/action="\?\/codeCheck"/g)).toHaveLength(3);
  for (const method of ["authenticator", "email", "backup"]) expect(body).toContain(`value="${method}"`);
  expect(body).not.toContain("<script");
});
