import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/account") } }));

type Props = Parameters<typeof Page>[1];
const data = { account: null, confirm: null, server: null, trust: null, exportError: null, exportStepUp: false };

test("account details that failed to load say so with Try again", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your account details couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/account"[^>]*>[\s\S]*?Try again/);
});

test("a download that asks for a confirmation says so and offers the code forms without script", () => {
  const confirm = { passkeys: 0, authenticator: false, email: "m•••@example.com", backupCodes: 0 };
  const asked = {
    ...data,
    confirm,
    exportError: "Confirm it's you, then download your data again.",
    exportStepUp: true,
  };
  const { body } = render(Page, { props: { data: asked, form: null } as unknown as Props });
  expect(body).toContain("Confirm it's you, then download your data again.");
  expect(body).toContain('action="?/confirmCodeSend"');
  expect(render(Page, { props: { data, form: null } as unknown as Props }).body).not.toContain(
    'action="?/confirmCodeSend"',
  );
});
