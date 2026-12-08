import { expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";

const config = vi.hoisted(() => ({ SUPPORT_CONTACT: undefined as string | undefined }));
vi.mock("#lib/server/runtime.ts", () => ({ config }));

const help = () => load({} as never);

test("an_email_contact_is_a_mailto_link", () => {
  config.SUPPORT_CONTACT = "help@unset.test";
  expect(help()).toEqual({ support: { href: "mailto:help@unset.test", label: "help@unset.test" } });
});

test("a_web_contact_is_linked_as_given", () => {
  config.SUPPORT_CONTACT = "https://unset.test/support";
  expect(help()).toEqual({ support: { href: "https://unset.test/support", label: "https://unset.test/support" } });
});

test("no_contact_says_none_is_published", () => {
  config.SUPPORT_CONTACT = undefined;
  expect(help()).toEqual({ support: null });
});
