import { isHttpError, isRedirect } from "@sveltejs/kit";
import { expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";

const { community } = vi.hoisted(() => ({ community: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { community } }) }));
vi.mock("$app/paths", () => ({
  resolve: (route: string, params: { actor: string }) =>
    route.replace("/(app)", "").replace("[actor=actor]", params.actor),
}));

const GROUP = { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test" };
const visit = (actor: string) =>
  Promise.resolve(
    load({
      params: { actor },
      url: new URL(`https://unset.test/communities/${actor}`),
      locals: { deadline: AbortSignal.timeout(5000) },
      setHeaders: () => undefined,
    } as never),
  ).catch((cause: unknown) => cause);

test("a visitor sees the community at its handle", async () => {
  community.mockResolvedValue({ ok: true, community: { ...GROUP, about: { displayName: "Riders" } } });
  expect(await visit("riders.c.unset.test")).toEqual({ community: { ...GROUP, about: { displayName: "Riders" } } });
});

test("its DID moves to its handle", async () => {
  community.mockResolvedValue({ ok: true, community: GROUP });
  expect(await visit(GROUP.did)).toMatchObject({ status: 301, location: "/communities/riders.c.unset.test" });
});

test("no such community is a 404, and a host that can't answer a 503", async () => {
  community.mockResolvedValue({ ok: false, code: "http.not_found" });
  const missing = await visit("nobody.c.unset.test");
  expect(isHttpError(missing) && missing.status).toBe(404);
  community.mockResolvedValue({ ok: false, code: "service.unavailable" });
  const down = await visit("riders.c.unset.test");
  expect(isHttpError(down) && down.status).toBe(503);
  expect(isRedirect(down)).toBe(false);
});
