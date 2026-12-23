// A run asked for by the plugin's page names what that page was opened with, never what is installed when it is sent.
import { expect, test, vi } from "vitest";
import { messageOf } from "#lib/errors/index.ts";
import { actions } from "./+page.server.ts";

const { invokePlugin } = vi.hoisted(() => ({ invokePlugin: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { invokePlugin } }) }));

const send = (fields: Record<string, string>) =>
  actions.invoke({
    params: { name: "hello" },
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.test/plugins/hello", { method: "POST", body: new URLSearchParams(fields) }),
  } as unknown as Parameters<typeof actions.invoke>[0]);

const changed = { status: 409, data: { error: messageOf("plugins.changed"), changed: true } };

test("a run names what its page was opened with, and says when that is no longer there", async () => {
  invokePlugin.mockResolvedValueOnce({ ok: true, outcome: { ok: true, value: 1 } });
  expect(await send({ input: "1", opened: "7/a.1" })).toEqual({ outcome: { ok: true, value: 1 } });
  expect(invokePlugin).toHaveBeenCalledWith("t", "hello", 1, "7/a.1", expect.anything());
  invokePlugin.mockResolvedValueOnce({ ok: false, code: "plugins.changed" });
  expect(await send({ input: "1", opened: "7/a.1" })).toMatchObject(changed);
});

test("a run that names nothing is refused, and nothing is sent", async () => {
  invokePlugin.mockClear();
  expect(await send({ input: "1" })).toMatchObject(changed);
  expect(invokePlugin).not.toHaveBeenCalled();
});
