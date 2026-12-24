// The account page as the server renders it, for a browser without JavaScript: the client swaps the plain code
// forms for the script confirmation once mounted.
import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/account") } }));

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
};

const confirm = { passkeys: 0, authenticator: false, email: "m•••@example.com", backupCodes: 0 };
const askedToConfirm = {
  ...data,
  account: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "member.test" },
  confirm,
  exportError: "Confirm it's you, then download your data again.",
  exportStepUp: true,
};
const KEPT = "&amp;export_error=export.passkey_required";

test("a download that asks for a confirmation says so and offers the code forms without script", () => {
  const { body } = render(Page, { props: { data: askedToConfirm, form: null } as unknown as Props });
  expect(body).toContain("Confirm it's you, then download your data again.");
  expect(body).toContain(`action="?/confirmCodeSend${KEPT}"`);
  expect(render(Page, { props: { data, form: null } as unknown as Props }).body).not.toContain(
    'action="?/confirmCodeSend',
  );
});

test("without script, the download's confirmation keeps asking through the code sent and checked", () => {
  const sent = render(Page, { props: { data: askedToConfirm, form: { sent: true } } as unknown as Props }).body;
  expect(sent).toContain("A code is on its way to m•••@example.com.");
  expect(sent).toContain(`action="?/codeCheck${KEPT}"`);
  expect(sent.match(/id="confirm-plain-title"/g)).toHaveLength(1);
  const checked = render(Page, { props: { data: askedToConfirm, form: { checked: true } } as unknown as Props }).body;
  expect(checked).toContain("Confirmed for the next five minutes. Download your unset data again.");
  expect(checked).not.toContain("Confirm it's you, then download your data again.");
  expect(checked.match(/id="confirm-plain-title"/g)).toHaveLength(1);
});

test("without script, only the code forms that deleting asks for confirm it", () => {
  const props = { data: { ...askedToConfirm, exportError: null, exportStepUp: false }, form: { stepUp: true } };
  const purpose = 'name="purpose" value="account_deletion"';
  expect(render(Page, { props: props as unknown as Props }).body).toContain(purpose);
  expect(render(Page, { props: { data: askedToConfirm, form: null } as unknown as Props }).body).not.toContain(purpose);
});
