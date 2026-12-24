import { isRedirect } from "@sveltejs/kit";
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const accounts = vi.hoisted(() => ({
  community: vi.fn(),
  communityStanding: vi.fn(),
  communityJoinForm: vi.fn(),
  askToJoinCommunity: vi.fn(),
}));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));
vi.mock("$app/paths", () => ({
  resolve: (route: string, params: { actor: string }) =>
    route.replace("/(app)", "").replace("[actor=actor]", params.actor),
}));

const GROUP = { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test" };
const ME = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };
const FORM = { rules: [{ title: "Be kind" }], questions: ["Why join?", "Where do you ride?"] };
const cookies = { delete: () => undefined, set: () => undefined };
const visit = (member: typeof ME | null = ME) =>
  Promise.resolve(
    load({
      params: { actor: GROUP.handle },
      url: new URL(`https://unset.test/communities/${GROUP.handle}/join`),
      locals: { deadline: AbortSignal.timeout(5000), member: member ?? undefined },
      cookies,
    } as never),
  ).catch((cause: unknown) => cause);
const send = (answers: string[], member: typeof ME | null = ME) => {
  const body = new URLSearchParams(FORM.questions.map((question) => ["question", question]));
  for (const answer of answers) body.append("answer", answer);
  return Promise.resolve(
    actions.default?.({
      params: { actor: GROUP.handle },
      url: new URL(`https://unset.test/communities/${GROUP.handle}/join?community=${GROUP.did}`),
      request: new Request(`https://unset.test/communities/${GROUP.handle}/join`, { method: "POST", body }),
      locals: { deadline: AbortSignal.timeout(5000), member: member ?? undefined },
      cookies,
    } as never),
  ).catch((cause: unknown) => cause);
};

beforeEach(() => {
  for (const mock of Object.values(accounts)) mock.mockReset();
  accounts.community.mockResolvedValue({ ok: true, community: { ...GROUP, about: { displayName: "Riders" } } });
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "none", joinPolicy: "approval", admits: false },
  });
  accounts.communityJoinForm.mockResolvedValue({ ok: true, form: FORM });
});

test("someone not in a community that approves members sees its rules and questions", async () => {
  expect(await visit()).toEqual({ community: { ...GROUP, about: { displayName: "Riders" } }, form: FORM });
});

test("a visitor signs in first; one already in, waiting, or at a community that does not approve goes back", async () => {
  expect(isRedirect(await visit(null))).toBe(true);
  for (const standing of [
    { status: "member", joinPolicy: "approval", admits: false },
    { status: "pending", joinPolicy: "approval", admits: false },
    { status: "none", joinPolicy: "open", admits: false },
    { status: "none", joinPolicy: "invite", admits: false },
  ]) {
    accounts.communityStanding.mockResolvedValue({ ok: true, standing });
    expect(await visit()).toMatchObject({ status: 303, location: `/communities/${GROUP.handle}` });
  }
});

test("sending the answers asks to join and goes back to the community; a refusal keeps what they wrote", async () => {
  accounts.askToJoinCommunity.mockResolvedValue({ ok: true, standing: { status: "pending", admits: false } });
  expect(await send(["Fun", "Hills"])).toMatchObject({ status: 303, location: `/communities/${GROUP.handle}` });
  expect(accounts.askToJoinCommunity.mock.calls[0]?.slice(0, 3)).toEqual([
    "t",
    GROUP.did,
    { questions: FORM.questions, answers: ["Fun", "Hills"] },
  ]);
  accounts.askToJoinCommunity.mockResolvedValue({ ok: false, code: "community.answers_needed" });
  expect(await send(["Fun", ""])).toMatchObject({
    status: 400,
    data: {
      written: [
        { question: "Why join?", answer: "Fun" },
        { question: "Where do you ride?", answer: "" },
      ],
      error: expect.stringContaining("Answer each question") as unknown,
    },
  });
  expect(isRedirect(await send(["Fun"], null))).toBe(true);
});
