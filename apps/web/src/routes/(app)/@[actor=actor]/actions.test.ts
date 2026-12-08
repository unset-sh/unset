// A backend that cannot answer a mute is a message on the page, not a thrown 503 the form cannot show.
import { expect, test, vi } from "vitest";
import { AppError } from "#lib/errors/index.ts";
import { actions } from "./+page.server.ts";

const { setSafety } = vi.hoisted(() => ({ setSafety: vi.fn() }));
vi.mock("#lib/server/runtime.ts", () => ({ config: {} }));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: { setSafety } }) }));

const event = () =>
  ({
    locals: { member: { token: "t" }, deadline: AbortSignal.timeout(5000) },
    cookies: {},
    request: new Request("https://unset.test/@a", {
      method: "POST",
      body: new URLSearchParams({ did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", on: "0" }),
    }),
  }) as Parameters<NonNullable<typeof actions.mute>>[0];

test("an unavailable backend fails the mute with a message and its kind", async () => {
  setSafety.mockRejectedValue(new AppError("service.unavailable"));
  expect(await actions.mute?.(event())).toMatchObject({ status: 503, data: { kind: "mute" } });
});
