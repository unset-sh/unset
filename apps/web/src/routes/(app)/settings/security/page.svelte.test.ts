import { render, screen } from "@testing-library/svelte";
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
  render(Page, {
    props: { data: failed, form: null } as unknown as Props,
  });
  expect(screen.getByText("Your passkeys couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByText("Your Messages passkeys couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByText("Your signed-in browsers couldn't be loaded")).toBeInTheDocument();
  expect(screen.getByText("Your connected apps couldn't be loaded")).toBeInTheDocument();
  const again = screen.getAllByRole("link", { name: /Try again/ });
  expect(again.map((link) => link.getAttribute("href"))).toContain("/settings/security");
});

test("browsers that need a new sign-in ask for it, not for Try again", () => {
  const data = {
    ...failed,
    devicesError: "Sign in again to see your browsers.",
    deviceSignInAgain: true,
  };
  render(Page, {
    props: { data, form: null } as unknown as Props,
  });
  expect(screen.queryByText("Your signed-in browsers couldn't be loaded")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Sign out to sign in again/ })).toBeInTheDocument();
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
  const first = render(Page, { props: { data: alone, form: null } as unknown as Props });
  expect(screen.queryByRole("button", { name: /Sign out everywhere else/ })).not.toBeInTheDocument();
  first.unmount();
  const shared = {
    ...failed,
    devices: [browser("a", true), browser("b", false)],
  };
  render(Page, {
    props: { data: shared, form: null } as unknown as Props,
  });
  const button = screen.getByRole("button", { name: /Sign out everywhere else/ });
  expect(button).toHaveAttribute("type", "submit");
  expect(button.closest("form")).toHaveAttribute("action", "?/endOthers");
});

test("once done, the page says the other browsers and agents are gone", () => {
  const data = { ...failed, devices: [browser("a", true)] };
  render(Page, {
    props: { data, form: { endedOthers: true } } as unknown as Props,
  });
  expect(screen.getByText("Every other browser is signed out, and your agents are disconnected.")).toBeInTheDocument();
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
  const { container } = render(Page, {
    props: { data: { ...failed, agents }, form: null } as unknown as Props,
  });
  expect(screen.getByText("Helper")).toBeInTheDocument();
  expect(screen.getByText("See your page as the public sees it.")).toBeInTheDocument();
  expect(screen.getByText(/Last used/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Disconnect Unnamed app" })).toBeInTheDocument();
  expect(container.querySelectorAll('form[action="?/disconnect"]')).toHaveLength(2);
  expect(container.querySelector('input[value="https://agent.example/c.json"]')).toBeInTheDocument();
});

test("no connected apps says so", () => {
  render(Page, {
    props: { data: { ...failed, agents: [] }, form: null } as unknown as Props,
  });
  expect(screen.getByText("No apps are connected.")).toBeInTheDocument();
});
