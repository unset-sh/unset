// The inbox read starts before the layout answers: the layout is the shorter read and the inbox must not wait behind it.
import { expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";

const { inbox } = vi.hoisted(() => ({ inbox: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { inbox } }) }));

test("the inbox is asked for before the layout data has arrived", async () => {
  inbox.mockResolvedValue({ ok: true, inbox: { requests: [] } });
  let layout: (data: unknown) => void = () => undefined;
  const parent = () => new Promise((resolve) => (layout = resolve));
  const event = {
    parent,
    url: new URL("https://unset.test/notifications"),
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
  } as unknown as Parameters<typeof load>[0];
  const loading = load(event);
  expect(inbox).toHaveBeenCalledOnce();
  layout({ inbox: [] });
  expect(await loading).toMatchObject({ inbox: [], requests: [] });
});
