// Settings › Plugins as the server renders it, for an installed plugin whose newer version asks for more.
import { render } from "svelte/server";
import { expect, test } from "vitest";
import Page from "./+page.svelte";

const plugin = {
  name: "hello",
  title: "Hello",
  version: "2.1.0",
  description: "Says hello.",
  ui: "a".repeat(64),
  operations: [
    { id: "sh.unset.plugin.profile.read", consent: "Read your profile" },
    { id: "sh.unset.plugin.notify", consent: "Send you notices" },
  ],
  installation: { enabled: true, operations: ["sh.unset.plugin.profile.read"], authorChanged: false },
  notAllowed: ["Send you notices"],
  by: "@unset.sh",
  openable: true,
};

test("an installed plugin that asks for a permission the member has not allowed says so and leaves it unticked", () => {
  const { body } = render(Page, { props: { data: { plugins: [plugin] } as never, params: {} as never, form: null } });
  expect(body).toContain("asks for 1 permission you have not allowed");
  expect(body.match(/value="sh\.unset\.plugin\.notify"[^>]*>/)?.[0]).not.toContain('checked=""');
});

test("a plugin with everything allowed shows no notice", () => {
  const { body } = render(Page, {
    props: { data: { plugins: [{ ...plugin, notAllowed: [] }] } as never, params: {} as never, form: null },
  });
  expect(body).not.toContain("not allowed");
});

test("a refusal that asks to confirm shows the confirm step as plain forms, and the refusal", () => {
  const { body } = render(Page, {
    props: {
      data: { plugins: [plugin], confirm: { authenticator: true, email: null, backupCodes: 0 } } as never,
      params: {} as never,
      form: { pluginError: "Confirm it's you first.", stepUp: true } as never,
    },
  });
  expect(body).toContain("Code from your authenticator app");
  expect(body).toContain("Confirm it's you first.");
  const confirmed = render(Page, {
    props: {
      data: { plugins: [plugin], confirm: null } as never,
      params: {} as never,
      form: { checked: true } as never,
    },
  });
  expect(confirmed.body).toMatch(
    /Confirmed for the next five minutes. Then save the plugin(&#39;|')s permissions again./,
  );
});

test("shows who wrote each plugin", () => {
  const { body } = render(Page, { props: { data: { plugins: [plugin] } as never, params: {} as never, form: null } });
  expect(body).toContain("by @unset.sh");
});

test("a plugin whose author changed says so, cannot be opened, and is added again rather than saved", () => {
  const changed = {
    ...plugin,
    by: "did:plc:newauthornewauthornewau",
    openable: false,
    installation: { ...plugin.installation, authorChanged: true },
  };
  const { body } = render(Page, { props: { data: { plugins: [changed] } as never, params: {} as never, form: null } });
  expect(body).toContain("now comes from did:plc:newauthornewauthornewau");
  expect(body).not.toContain(">Open<");
  expect(body).toContain("Add Hello");
  expect(body).not.toContain("asks for 1 permission");
});
