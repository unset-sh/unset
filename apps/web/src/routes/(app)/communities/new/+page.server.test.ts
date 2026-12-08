import { isRedirect } from "@sveltejs/kit";
import { expect, test, vi } from "vitest";
import { actions } from "./+page.server.ts";

const { foundCommunity } = vi.hoisted(() => ({ foundCommunity: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { foundCommunity } }) }));
vi.mock("$app/paths", () => ({
  resolve: (route: string, params: { actor: string }) =>
    route.replace("/(app)", "").replace("[actor=actor]", params.actor),
}));

test("a founded community sends the founder to its page, so a reload does not found it again", async () => {
  foundCommunity.mockResolvedValue({ ok: true, handle: "foo" });
  const request = new Request("https://unset.test/communities/new", {
    method: "POST",
    body: new URLSearchParams({ name: "foo", displayName: "Foo" }),
  });
  const event = { request, locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) }, cookies: {} };
  const thrown = await Promise.resolve(actions.default?.(event as never)).catch((cause: unknown) => cause);
  expect(isRedirect(thrown)).toBe(true);
  expect(thrown).toMatchObject({ status: 303, location: "/communities/foo" });
});
