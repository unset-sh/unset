import { expect, test } from "bun:test";
import { type GuardedRequest, type NetGuard, NetGuardError, type NetGuardCode, type Policy } from "../egress/index.ts";
import { createPictureSource } from "./index.ts";

function sourceAnswering(answer: (req: GuardedRequest) => Promise<{ status: number; body: Uint8Array }>) {
  const asked: { policy: Policy; req: GuardedRequest }[] = [];
  const guard: NetGuard = {
    request: async (policy, req) => {
      asked.push({ policy, req });
      return { headers: {}, ...(await answer(req)) };
    },
  };
  return { read: createPictureSource({ guard, timeoutMs: 8_000, maxBytes: 10_000_000 }), asked };
}

const failing = (code: NetGuardCode) => sourceAnswering(() => Promise.reject(new NetGuardError(code))).read;

test("a_picture_is_asked_for_under_its_own_policy_with_its_caps_and_redirects", async () => {
  const bytes = new Uint8Array([1, 2]);
  const { read, asked } = sourceAnswering(() => Promise.resolve({ status: 200, body: bytes }));
  expect(await read("https://images.example/a.jpg")).toEqual({ ok: true, bytes });
  const [{ policy, req } = { policy: undefined, req: undefined }] = asked;
  expect(policy?.name).toBe("picture-source");
  expect(policy?.kind).toBe("public");
  expect(req).toMatchObject({ timeoutMs: 8_000, maxBytes: 10_000_000, redirects: 3 });
  expect(req?.accept).toContain("image/webp");
  expect(req?.accept).not.toContain("image/svg+xml");
});

test("what_the_source_or_guard_refuses_is_refused_and_a_network_failure_unavailable", async () => {
  for (const code of [
    "egress.private_address",
    "egress.redirect",
    "egress.content_type",
    "egress.too_large",
  ] as const) {
    expect(await failing(code)("https://images.example/a")).toEqual({ ok: false, code: "refused" });
  }
  for (const code of ["egress.timeout", "egress.connect", "egress.dns_failed"] as const) {
    expect(await failing(code)("https://images.example/a")).toEqual({ ok: false, code: "unavailable" });
  }
  const missing = sourceAnswering(() => Promise.resolve({ status: 404, body: new Uint8Array() })).read;
  expect(await missing("https://images.example/a")).toEqual({ ok: false, code: "refused" });
  const down = sourceAnswering(() => Promise.resolve({ status: 503, body: new Uint8Array([1]) })).read;
  expect(await down("https://images.example/a")).toEqual({ ok: false, code: "unavailable" });
});
