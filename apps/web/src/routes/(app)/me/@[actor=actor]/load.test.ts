import { beforeEach, expect, test, vi } from "vitest";

const failed = { ok: false as const, code: "profile.pds_unavailable" };
/** The reads that answer; the others fail. */
const answers: { profile?: unknown; publicProfile?: unknown; ownCards?: unknown } = vi.hoisted(() => ({}));
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    accounts: {
      profile: async () => answers.profile ?? failed,
      publicProfile: async () => answers.publicProfile ?? failed,
      visibility: async () => failed,
      ownCards: async () => answers.ownCards ?? failed,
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

beforeEach(() => {
  answers.profile = undefined;
  answers.publicProfile = undefined;
  answers.ownCards = undefined;
});

test("who sees the page is unknown, never public, when that read alone fails", async () => {
  const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.example" };
  answers.profile = { ok: true, profile };
  answers.publicProfile = { ok: true, profile, cards: [], search: {}, style: {} };
  expect(await load(event("http://web/me/@ada.example"))).toMatchObject({ profile, pageLevel: null });
  expect(await load(event("http://web/me/@ada.example?view=public"))).toMatchObject({ profile, pageLevel: null });
});

test("only a sign-in without the permission for the private cards is asked for a new one", async () => {
  const profile = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.example" };
  answers.profile = { ok: true, profile };
  expect(await load(event("http://web/me/@ada.example"))).toMatchObject({ cards: null, signInAgain: false });
  answers.ownCards = { ok: false, code: "profile.sign_in_again" };
  expect(await load(event("http://web/me/@ada.example"))).toMatchObject({ cards: null, signInAgain: true });
});

test("a failed read keeps the audience preview the address asked for", async () => {
  const data = await load(event("http://web/me/@ada.example?view=public&as=friends"));
  expect(data).toMatchObject({ profile: null, asPublic: true });
});

test("a failed read of the editing view stays the editing view", async () => {
  const data = await load(event("http://web/me/@ada.example"));
  expect(data).toMatchObject({ profile: null, asPublic: false });
});

test("the editor is told that the member has no page yet only when the API says so", async () => {
  answers.profile = { ok: true, profile: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", handle: "ada.example" } };
  expect(await load(event("http://web/me/@ada.example"))).toMatchObject({ noPage: false });
  answers.ownCards = { ok: true, cards: [] };
  expect(await load(event("http://web/me/@ada.example"))).toMatchObject({ noPage: false });
  answers.ownCards = { ok: true, cards: [], noPage: true };
  expect(await load(event("http://web/me/@ada.example"))).toMatchObject({ noPage: true });
});
