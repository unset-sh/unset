import { isHttpError, isRedirect } from "@sveltejs/kit";
import { beforeEach, expect, test, vi } from "vitest";
import { actions, load } from "./+page.server.ts";

const accounts = vi.hoisted(() => ({
  community: vi.fn(),
  communityStanding: vi.fn(),
  setCommunityJoinPolicy: vi.fn(),
  communityJoinForm: vi.fn(),
  communityAvatar: vi.fn(),
  saveCommunityJoinForm: vi.fn(),
}));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts }) }));
vi.mock("$app/paths", () => ({
  resolve: (route: string, params: { actor: string }) =>
    route.replace("/(app)", "").replace("[actor=actor]", params.actor),
}));

const GROUP = { did: "did:plc:cccccccccccccccccccccccc", handle: "riders.c.unset.test" };
const ME = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };
const locals = (member?: typeof ME) => ({ deadline: AbortSignal.timeout(5000), member });
const visit = (member?: typeof ME) =>
  Promise.resolve(
    load({
      params: { actor: GROUP.handle },
      url: new URL(`https://unset.test/communities/${GROUP.handle}/settings`),
      locals: locals(member),
      cookies: { delete: () => undefined, set: () => undefined },
    } as never),
  ).catch((cause: unknown) => cause);
const post = (action: "joinPolicy" | "joinForm", body: URLSearchParams, member: typeof ME | null = ME) =>
  Promise.resolve(
    actions[action]?.({
      params: { actor: GROUP.handle },
      url: new URL(`https://unset.test/communities/${GROUP.handle}/settings?community=${GROUP.did}&/${action}`),
      request: new Request(`https://unset.test/communities/${GROUP.handle}/settings`, {
        method: "POST",
        body,
      }),
      locals: locals(member ?? undefined),
      cookies: { delete: () => undefined, set: () => undefined },
    } as never),
  ).catch((cause: unknown) => cause);
const save = (fields: Record<string, string>, member: typeof ME | null = ME) =>
  post("joinPolicy", new URLSearchParams(fields), member);
/** An admin wherever they come in the member list, which the page does not read. */
const ADMIN_TABS = ["public", "members", "admins"];
const FORM = { rules: [{ title: "Be kind", text: "No insults." }], questions: ["Why join?"] };

beforeEach(() => {
  for (const mock of Object.values(accounts)) mock.mockReset();
  accounts.community.mockResolvedValue({ ok: true, community: { ...GROUP, about: { displayName: "Riders" } } });
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ADMIN_TABS, joinPolicy: "approval", admits: true },
  });
  accounts.communityJoinForm.mockResolvedValue({ ok: true, form: FORM });
  accounts.communityAvatar.mockResolvedValue({ ok: true, avatar: "file-1", cid: "about-1" });
});

test("an admin sees how people join now, and the avatar with the version a change to it names", async () => {
  expect(await visit(ME)).toEqual({
    community: { ...GROUP, about: { displayName: "Riders" } },
    joinPolicy: "approval",
    form: FORM,
    avatar: { file: "file-1", cid: "about-1" },
  });
});

test("a policy the host does not say is unknown to the page, not open", async () => {
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "member", tabs: ADMIN_TABS, admits: true },
  });
  expect(await visit(ME)).toMatchObject({ joinPolicy: null, form: FORM });
});

test("a visitor is sent to sign in, and a member who is no admin is refused", async () => {
  const visitor = await visit();
  expect(isRedirect(visitor)).toBe(true);
  expect(visitor).toMatchObject({ status: 303 });
  const plain = { status: "member", tabs: ["public", "members"], admits: true };
  accounts.communityStanding.mockResolvedValue({ ok: true, standing: plain });
  const member = await visit(ME);
  expect(isHttpError(member)).toBe(true);
  expect(member).toMatchObject({ status: 403 });
  accounts.communityStanding.mockResolvedValue({
    ok: true,
    standing: { status: "none", tabs: ["public"], admits: false },
  });
  expect(await visit(ME)).toMatchObject({ status: 403 });
});

test("a standing the host can't give is a failed load, not a refusal", async () => {
  accounts.communityStanding.mockResolvedValue({ ok: false, code: "community.unreachable" });
  expect(await visit(ME)).toMatchObject({ status: 503 });
});

test("saving sends the choice as the member; the API's refusal and a made-up choice are shown", async () => {
  accounts.setCommunityJoinPolicy.mockResolvedValue({ ok: true });
  expect(await save({ joinPolicy: "invite" })).toEqual({ saved: "invite" });
  expect(accounts.setCommunityJoinPolicy.mock.calls.map((call): unknown[] => call.slice(0, 3))).toEqual([
    ["t", GROUP.did, "invite"],
  ]);
  expect(await save({ joinPolicy: "anyone" })).toMatchObject({ status: 400 });
  accounts.setCommunityJoinPolicy.mockResolvedValue({ ok: false, code: "community.settings_forbidden" });
  expect(await save({ joinPolicy: "open" })).toMatchObject({
    status: 403,
    data: { error: expect.stringContaining("admins") as unknown },
  });
  expect(accounts.setCommunityJoinPolicy).toHaveBeenCalledTimes(2);
  const signedOut = await save({ joinPolicy: "open" }, null);
  expect(isRedirect(signedOut)).toBe(true);
});

test("saving the join form sends its rules and questions as the member, and shows a refusal with what they wrote", async () => {
  accounts.saveCommunityJoinForm.mockResolvedValue({ ok: true });
  const body = new URLSearchParams();
  for (const [key, value] of [
    ["ruleTitle", "Be kind"],
    ["ruleText", "No insults."],
    ["ruleTitle", ""],
    ["ruleText", ""],
    ["question", "Why join?"],
    ["question", ""],
  ] as const)
    body.append(key, value);
  expect(await post("joinForm", body)).toEqual({ formSaved: true });
  expect(accounts.saveCommunityJoinForm.mock.calls[0]?.slice(0, 3)).toEqual([
    "t",
    GROUP.did,
    { rules: [{ title: "Be kind", text: "No insults." }], questions: ["Why join?"] },
  ]);
  accounts.saveCommunityJoinForm.mockResolvedValue({ ok: false, code: "community.settings_forbidden" });
  expect(await post("joinForm", body)).toMatchObject({
    status: 403,
    data: { formError: expect.stringContaining("admins") as unknown, form: FORM },
  });
});
