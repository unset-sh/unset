// The account page as the server renders it, for a browser without JavaScript: the client swaps the plain code
// forms for the script confirmation once mounted.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const SERVER = "https://pds.example";
vi.mock("$app/state", () => ({
  page: {
    url: new URL("https://unset.test/settings/account?export_error=export.sign_in_again"),
    data: { openedFor: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" },
  },
}));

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

const confirm = { passkeys: 0, authenticator: false, email: "m•••@example.com", backupCodes: 0 };
const askedToConfirm = {
  ...data,
  account: { did: ADA, handle: "member.test" },
  confirm,
  exportError: "Confirm it's you, then download your data again.",
  exportStepUp: true,
};
const KEPT = "&amp;export_error=export.passkey_required";

test("a download that asks for a confirmation says so and offers the code forms without script", () => {
  const { body } = render(Page, { props: { data: askedToConfirm, form: null } as unknown as Props });
  expect(body).toContain("Confirm it's you, then download your data again.");
  expect(body).toContain(`action="?/confirmCodeSend=${encodeURIComponent(ADA)}${KEPT}"`);
  expect(render(Page, { props: { data, form: null } as unknown as Props }).body).not.toContain(
    'action="?/confirmCodeSend',
  );
});

/** The form around the button named `name`, as the server drew it. */
const formOf = (body: string, name: string) =>
  body.split("<form").find((form) => form.split("</form>")[0]?.includes(name)) ?? "";

test("without script the private file is asked for by a plain form of this member's, and the public copy by a link", () => {
  const { body } = render(Page, {
    props: {
      data: { ...askedToConfirm, server: SERVER },
      form: null,
    } as unknown as Props,
  });
  const form = formOf(body, "Download your unset data");
  expect(form).toContain('method="POST"');
  expect(form).toContain('action="/settings/account/export?member=did%3Aplc%3Aaaaaaaaaaaaaaaaaaaaaaaaa"');
  expect(body).not.toContain('href="/settings/account/export');
  expect(body).toContain(`href="${SERVER}/xrpc/com.atproto.sync.getRepo?did=did%3Aplc%3Aaaaaaaaaaaaaaaaaaaaaaaaa"`);
});

test("without script, a download that needs a new sign-in offers one that comes back without the refusal", () => {
  const old = {
    ...askedToConfirm,
    exportError: "Sign in again.",
    exportStepUp: false,
    exportSignInAgain: true,
  };
  const form = formOf(render(Page, { props: { data: old, form: null } as unknown as Props }).body, "Sign in again");
  expect(form).toContain('action="/login/again?member=');
  expect(form).toContain('name="next" value="/settings/account"');
});

test("without script, the download's confirmation keeps asking through the code sent and checked", () => {
  const sent = render(Page, { props: { data: askedToConfirm, form: { sent: true } } as unknown as Props }).body;
  expect(sent).toContain("A code is on its way to m•••@example.com.");
  expect(sent).toContain(`action="?/codeCheck=${encodeURIComponent(ADA)}${KEPT}"`);
  expect(sent.match(/id="confirm-plain-title"/g)).toHaveLength(1);
  const checked = render(Page, {
    props: {
      data: askedToConfirm,
      form: { checked: true },
    } as unknown as Props,
  }).body;
  expect(checked).toContain("Confirmed for the next five minutes. You can now download your unset data once.");
  expect(checked).not.toContain("Confirm it's you, then download your data again.");
  expect(checked.match(/id="confirm-plain-title"/g)).toHaveLength(1);
});

test("without script, only the code forms that deleting asks for confirm it", () => {
  const props = { data: { ...askedToConfirm, exportError: null, exportStepUp: false }, form: { stepUp: true } };
  const purpose = 'name="purpose" value="account_deletion"';
  expect(render(Page, { props: props as unknown as Props }).body).toContain(purpose);
  expect(render(Page, { props: { data: askedToConfirm, form: null } as unknown as Props }).body).not.toContain(purpose);
});
