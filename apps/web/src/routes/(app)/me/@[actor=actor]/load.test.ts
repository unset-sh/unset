import { expect, test, vi } from "vitest";

const failed = { ok: false as const, code: "profile.pds_unavailable" };
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    accounts: {
      profile: async () => failed,
      visibility: async () => failed,
      ownCards: async () => failed,
      style: async () => failed,
    },
  }),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));
const { load } = await import("./+page.server.ts");

function event(address: string): Parameters<typeof load>[0] {
  return {
    locals: {
      reqId: "synthetic",
      deadline: AbortSignal.timeout(5000),
      clientIp: null,
      member: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "synthetic-session", email: "confirmed", legal: null },
    },
    params: { actor: "ada.example" },
    url: new URL(address),
  } as unknown as Parameters<typeof load>[0];
}

test("a failed read keeps the audience preview the address asked for", async () => {
  const data = await load(event("http://web/me/@ada.example?view=public&as=friends"));
  expect(data).toMatchObject({ profile: null, asPublic: true });
});

test("a failed read of the editing view stays the editing view", async () => {
  const data = await load(event("http://web/me/@ada.example"));
  expect(data).toMatchObject({ profile: null, asPublic: false });
});
