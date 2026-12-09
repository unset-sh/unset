// The shell's load reads nothing from the address, so SvelteKit runs it again only when the bell or chat count changes.
import { expect, test, vi } from "vitest";
import { load } from "./+layout.server.ts";

const { notifications } = vi.hoisted(() => ({ notifications: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: { CHAT_ORIGIN: undefined } }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { notifications, officialAccounts: async () => [] } }),
}));

test("the shell's load depends on the bell and chat count, never the address", async () => {
  notifications.mockResolvedValue({ ok: true, list: { entries: [], count: 0, more: false } });
  const depends = vi.fn();
  const event = {
    depends,
    get url(): never {
      throw new Error("the shell's load read the address");
    },
    request: new Request("https://unset.test/home"),
    cookies: {},
    locals: { member: { token: "t", did: "did:plc:alice" }, deadline: AbortSignal.timeout(5000) },
  } as unknown as Parameters<typeof load>[0];
  const data = await load(event);
  expect(depends).toHaveBeenCalledWith("app:bell", "app:chat-count");
  expect(notifications).toHaveBeenCalledWith("t", expect.anything(), 5);
  expect(data).toMatchObject({ ownActor: "did:plc:alice", bell: { state: "ready", count: 0 } });
});
