import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({ page: { url: new URL("https://unset.test/settings/security") } }));

type Props = Parameters<typeof Page>[1];
const failed = {
  passkeys: null,
  chatPasskeys: null,
  devices: null,
  devicesError: null,
  agents: null,
  deviceSignInAgain: false,
  confirm: null,
  shell: { chat: "https://chat.unset.test" },
};

test("lists that failed to load say so with Try again", () => {
  const { body } = render(Page, { props: { data: failed, form: null } as unknown as Props });
  expect(body).toContain("Your passkeys couldn't be loaded");
  expect(body).toContain("Your Messages passkeys couldn't be loaded");
  expect(body).toContain("Your signed-in browsers couldn't be loaded");
  expect(body).toContain("Your connected apps couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/security"[^>]*>[\s\S]*?Try again/);
});

test("browsers that need a new sign-in ask for it, not for Try again", () => {
  const data = { ...failed, devicesError: "Sign in again to see your browsers.", deviceSignInAgain: true };
  const { body } = render(Page, { props: { data, form: null } as unknown as Props });
  expect(body).not.toContain("Your signed-in browsers couldn't be loaded");
  expect(body).toContain("Sign out to sign in again");
});

test("connected apps show what each may do, when it was last used, and a Disconnect for each", () => {
  const agents = [
    {
      clientId: "https://agent.example/c.json",
      name: "Helper",
      scopes: ["profile.read", "offline_access"],
      connectedAt: "2026-12-14T10:00:00.000Z",
      lastUsedAt: "2026-12-14T11:30:00.000Z",
    },
    {
      clientId: "c2",
      scopes: ["profile.read"],
      connectedAt: "2026-12-13T09:00:00.000Z",
    },
  ];
  const { body } = render(Page, {
    props: { data: { ...failed, agents }, form: null } as unknown as Props,
  });
  expect(body).toContain("Helper");
  expect(body).toContain("See your page as the public sees it.");
  expect(body).toContain("Last used");
  expect(body).toContain("Disconnect Unnamed app");
  expect(body.match(/action="\?\/disconnect"/g)).toHaveLength(2);
  expect(body).toContain('value="https://agent.example/c.json"');
});

test("no connected apps says so", () => {
  const { body } = render(Page, {
    props: { data: { ...failed, agents: [] }, form: null } as unknown as Props,
  });
  expect(body).toContain("No apps are connected.");
});
