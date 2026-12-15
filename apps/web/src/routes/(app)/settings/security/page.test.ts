import { render } from "svelte/server";
import { expect, test, vi } from "vitest";
import Page from "./+page.svelte";

vi.mock("$app/state", () => ({
  page: { url: new URL("https://unset.test/settings/security") },
}));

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
  const { body } = render(Page, {
    props: { data: failed, form: null } as unknown as Props,
  });
  expect(body).toContain("Your passkeys couldn't be loaded");
  expect(body).toContain("Your Messages passkeys couldn't be loaded");
  expect(body).toContain("Your signed-in browsers couldn't be loaded");
  expect(body).toContain("Your connected apps couldn't be loaded");
  expect(body).toMatch(/<a[^>]*href="\/settings\/security"[^>]*>[\s\S]*?Try again/);
});

test("browsers that need a new sign-in ask for it, not for Try again", () => {
  const data = {
    ...failed,
    devicesError: "Sign in again to see your browsers.",
    deviceSignInAgain: true,
  };
  const { body } = render(Page, {
    props: { data, form: null } as unknown as Props,
  });
  expect(body).not.toContain("Your signed-in browsers couldn't be loaded");
  expect(body).toContain("Sign out to sign in again");
});

const browser = (id: string, current: boolean) => ({
  id,
  current,
  label: "Firefox on macOS",
  createdAt: "2026-12-14T10:00:00.000Z",
  lastActiveAt: "2026-12-14T10:00:00.000Z",
  address: null,
});

test("Sign out everywhere else shows only while another browser is signed in, and works without script", () => {
  const alone = { ...failed, devices: [browser("a", true)] };
  expect(render(Page, { props: { data: alone, form: null } as unknown as Props }).body).not.toContain(
    "Sign out everywhere else",
  );
  const shared = {
    ...failed,
    devices: [browser("a", true), browser("b", false)],
  };
  const { body } = render(Page, {
    props: { data: shared, form: null } as unknown as Props,
  });
  expect(body).toMatch(
    /<form[^>]*action="\?\/endOthers"[^>]*>[\s\S]*?<button[^>]*type="submit"[\s\S]*?Sign out everywhere else/,
  );
});

test("once done, the page says the other browsers and agents are gone", () => {
  const data = { ...failed, devices: [browser("a", true)] };
  const { body } = render(Page, {
    props: { data, form: { endedOthers: true } } as unknown as Props,
  });
  expect(body).toContain("Every other browser is signed out, and your agents are disconnected.");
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
