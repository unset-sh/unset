import { expect, test, vi } from "vitest";
import { load } from "./+page.server.ts";

const { myCommunities } = vi.hoisted(() => ({ myCommunities: vi.fn() }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { myCommunities } }),
}));

const visit = (member?: { did: string; token: string }) =>
  load({
    locals: { deadline: AbortSignal.timeout(5000), member },
    cookies: { delete: () => undefined, set: () => undefined },
  } as never);
const ME = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };

test("a visitor gets no list, and nothing is asked", async () => {
  expect(await visit()).toEqual({ signedIn: false, communities: null, more: false, error: null });
  expect(myCommunities).not.toHaveBeenCalled();
});

test("a member gets their communities", async () => {
  const riders = {
    did: "did:plc:cccccccccccccccccccccccc",
    handle: "riders.c.unset.test",
    displayName: "Riders",
  };
  myCommunities.mockResolvedValue({ ok: true, communities: [riders], more: true });
  expect(await visit(ME)).toEqual({ signedIn: true, communities: [riders], more: true, error: null });
});

test("a list the host could not give says why, with none shown", async () => {
  myCommunities.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await visit(ME)).toEqual({
    signedIn: true,
    communities: null,
    more: false,
    error: expect.stringContaining("can't be reached") as unknown,
  });
});
