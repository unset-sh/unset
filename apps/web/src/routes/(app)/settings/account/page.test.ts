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

test("account details that failed to load say so with Try again", () => {
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).toContain("Your account details couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/account"[^>]*>[\s\S]*?Try again/);
});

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

const deletion = {
  request: null,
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

test("before asking, the deletion request says when deletion becomes possible, when it lapses, and what goes and stays", () => {
  const { body } = render(Page, {
    props: {
      data: { ...data, account, confirm: methods, deletion },
      form: null,
    } as unknown as Props,
  });
  expect(body).toContain("Can't confirm it's you?");
  expect(body).toContain(when("2026-12-17T23:00:00.000Z"));
  expect(body).toContain(when("2026-12-24T23:00:00.000Z"));
  expect(body).toContain("Your notifications");
  expect(body).toContain("Your main account, handle and password, with your account provider");
  expect(body).toMatch(/<form[^>]*action="\?\/requestDeletion"/);
});

test("a pending request shows its times and a cancel button", () => {
  const request = {
    requestedAt: "2026-12-10T08:00:00.000Z",
    deletableFrom: "2026-12-13T08:00:00.000Z",
    expiresAt: "2026-12-20T08:00:00.000Z",
  };
  const { body } = render(Page, {
    props: {
      data: { ...data, account, confirm: methods, deletion: { ...deletion, request } },
      form: null,
    } as unknown as Props,
  });
  expect(body).toContain("Deletion requested");
  expect(body).toContain(when(request.deletableFrom));
  expect(body).toContain(when(request.expiresAt));
  expect(body).toMatch(/<form[^>]*action="\?\/cancelDeletion"[\s\S]*?Cancel the deletion request/);
  expect(body).not.toContain("Can't confirm it's you?");
});

test("a member with no way to confirm is not offered a request: they can delete after signing in", () => {
  const none = {
    passkeys: 0,
    authenticator: false,
    backupCodes: 0,
    email: null,
  };
  const { body } = render(Page, {
    props: {
      data: { ...data, account, confirm: none, deletion },
      form: null,
    } as unknown as Props,
  });
  expect(body).not.toContain("?/requestDeletion");
});
