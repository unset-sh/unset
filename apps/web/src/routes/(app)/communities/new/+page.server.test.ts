import { isRedirect } from "@sveltejs/kit";
import { expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const { foundCommunity, communityHandleDomain } = vi.hoisted(() => ({
  foundCommunity: vi.fn(),
  communityHandleDomain: vi.fn(),
}));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { foundCommunity, communityHandleDomain } }),
}));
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

test("the form learns what follows the address in the handle, and does without it when the host cannot say", async () => {
  const event = { locals: { deadline: AbortSignal.timeout(5000) } } as never;
  communityHandleDomain.mockResolvedValue({ ok: true, domain: ".c.unset.test" });
  expect(await load(event)).toEqual({ handleDomain: ".c.unset.test" });
  communityHandleDomain.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await load(event)).toEqual({ handleDomain: null });
});

test("the founder's choice of how people join reaches the API, and anything else is refused here", async () => {
  foundCommunity.mockReset();
  foundCommunity.mockResolvedValue({ ok: true, handle: "foo" });
  const post = (fields: Record<string, string>) =>
    Promise.resolve(
      actions.default?.({
        request: new Request("https://unset.test/communities/new", {
          method: "POST",
          body: new URLSearchParams({ name: "foo", displayName: "Foo", ...fields }),
        }),
        locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
        cookies: {},
      } as never),
    ).catch((cause: unknown) => cause);
  await post({ joinPolicy: "approval" });
  await post({});
  expect(await post({ joinPolicy: "closed" })).toMatchObject({ status: 400 });
  expect(foundCommunity.mock.calls.map((call): unknown => (call[1] as { joinPolicy: unknown }).joinPolicy)).toEqual([
    "approval",
    "open",
  ]);
});
