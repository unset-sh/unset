// A backend that cannot answer a mute is a message on the page, not a thrown 503 the form cannot show.
import { expect, test, vi } from "vitest";
import { AppError } from "#lib/errors/index.ts";
import { actions, load } from "./+page.server.ts";

const { setSafety, publicProfile } = vi.hoisted(() => ({
  setSafety: vi.fn(),
  publicProfile: vi.fn(),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({ accounts: { setSafety, publicProfile } }),
}));

const event = () =>
  ({
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.test/@a", {
      method: "POST",
      body: new URLSearchParams({
        did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
        on: "0",
      }),
    }),
  }) as Parameters<NonNullable<typeof actions.mute>>[0];

test("an unavailable backend fails the mute with a message and its kind", async () => {
  setSafety.mockRejectedValue(new AppError("service.unavailable"));
  expect(await actions.mute?.(event())).toMatchObject({
    status: 503,
    data: { kind: "mute" },
  });
});

test("the page's load can be rerun alone by app:relations, after a follow or a friend request", async () => {
  publicProfile.mockResolvedValue({ ok: false, code: "http.not_found" });
  const depends = vi.fn();
  const event = {
    params: { actor: "a" },
    setHeaders: vi.fn(),
    locals: {},
    depends,
  } as unknown as Parameters<typeof load>[0];
  await expect(load(event)).rejects.toBeDefined();
  expect(depends).toHaveBeenCalledWith("app:relations");
});
