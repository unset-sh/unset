// A community's forms after its handle moved to another community, or after its questions changed, while the page was
// open. Each form is posted as a browser without JavaScript posts it: to the address the page was drawn with.
import { render } from "svelte/server";
import { beforeEach, expect, test, vi } from "vitest";
import { ROUTES } from "#lib/server/http/routes.ts";
import { actions as pageActions } from "./+page.server.ts";
import Page from "./+page.svelte";
import { actions as joinActions, load as loadJoin } from "./join/+page.server.ts";
import JoinPage from "./join/+page.svelte";
import { actions as settingsActions, load as loadSettings } from "./settings/+page.server.ts";
import SettingsPage from "./settings/+page.svelte";

const HANDLE = "riders.c.unset.test";
const RIDERS = "did:plc:cccccccccccccccccccccccc";
const WALKERS = "did:plc:dddddddddddddddddddddddd";
const ME = { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", token: "t" };

const app = vi.hoisted((): { accounts: Record<string, unknown>; page: { url: URL; data: object } } => ({
  accounts: {},
  page: { url: new URL("https://unset.test/"), data: { openedFor: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" } },
}));
vi.mock("#lib/server/compose.ts", () => ({ services: () => ({ accounts: app.accounts }) }));
vi.mock("$app/state", () => ({ page: app.page }));

/** Where the handle leads now, or why nobody can say; how the member stands; each community's questions. */
let now: string;
let standing: object;
let questions: Record<string, string[]>;
/** Every write, with the community as it was named: a handle could move again between the check and the write. */
let writes: unknown[][];
/** How many bytes the last form sent took. */
let size: number;

const reached = (actor: string) => (actor.startsWith("did:") ? actor : now);
const write =
  (name: string) =>
  (_token: string, actor: string, ...rest: unknown[]) => {
    writes.push([name, actor, ...rest.slice(0, -1)]);
    return Promise.resolve({ ok: true, standing: { status: "pending", tabs: ["public"], admits: false } });
  };

beforeEach(() => {
  now = RIDERS;
  standing = { status: "none", joinPolicy: "approval", tabs: ["public"], admits: false };
  questions = { [RIDERS]: ["Why join?", "Where do you ride?"], [WALKERS]: ["Why walk?", "Which hills?"] };
  writes = [];
  const joining = write("join");
  app.accounts = {
    community: () =>
      Promise.resolve(
        now.startsWith("did:")
          ? {
              ok: true,
              community: { did: now, handle: HANDLE, about: { displayName: now === RIDERS ? "Riders" : "Walkers" } },
            }
          : { ok: false, code: now },
      ),
    communityStanding: (token: string, actor: string, change: string, deadline: unknown) =>
      change === "join" ? joining(token, actor, deadline) : Promise.resolve({ ok: true, standing }),
    communityJoinForm: (actor: string) =>
      Promise.resolve({
        ok: true,
        form: { rules: [{ title: `Rule of ${reached(actor)}` }], questions: questions[reached(actor)] },
      }),
    communityAvatar: () => Promise.resolve({ ok: true, avatar: null, cid: "" }),
    leaveCommunity: write("leave"),
    askToJoinCommunity: write("ask"),
    setCommunityJoinPolicy: write("policy"),
    saveCommunityJoinForm: write("form"),
  };
});

const locals = () => ({ deadline: AbortSignal.timeout(5000), member: ME });
const cookies = { delete: () => undefined, set: () => undefined };
const at = (path: string) => (app.page.url = new URL(`/communities/${HANDLE}${path}`, "https://unset.test"));

/** The page's form whose address holds `key`, as a browser would send it: its address, its hidden fields and the choices made. */
function formOf(html: string, key: string): { address: string; hidden: [string, string][]; multipart: boolean } {
  const text = (value: string) =>
    value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  for (const [, tag = "", body = ""] of html.matchAll(/<form([^>]*method="POST"[^>]*)>([\s\S]*?)<\/form>/g)) {
    const address = text(/ action="([^"]*)"/.exec(tag)?.[1] ?? "");
    if (!address.includes(key)) continue;
    const hidden = [...body.matchAll(/<input([^>]*)>/g)].flatMap(([, input = ""]): [string, string][] => {
      const of = (name: string) => text(new RegExp(` ${name}="([^"]*)"`).exec(input)?.[1] ?? "");
      const goes = of("type") === "hidden" || (of("type") === "radio" && / checked(?=[ =/]|$)/.test(input));
      return goes ? [[of("name"), of("value")]] : [];
    });
    return { address, hidden, multipart: tag.includes('enctype="multipart/form-data"') };
  }
  throw new Error(`no form for ${key}`);
}
type Action = (event: never) => unknown;
async function send(action: Action | undefined, html: string, key: string, typed: [string, string][] = []) {
  const { address, hidden, multipart } = formOf(html, key);
  const left = hidden.filter(([name]) => !typed.some(([other]) => other === name));
  const url = new URL(address, app.page.url);
  const fields = [...left, ...typed];
  const body = multipart ? new FormData() : new URLSearchParams(fields);
  if (body instanceof FormData) for (const [name, value] of fields) body.append(name, value);
  const request = new Request(url, { method: "POST", body });
  size = (await request.clone().arrayBuffer()).byteLength;
  app.page.url = url;
  const event = { params: { actor: HANDLE }, url, request, locals: locals(), cookies };
  return (await Promise.resolve(action?.(event as never)).catch((cause: unknown) => cause)) as {
    status?: number;
    location?: string;
    data?: Record<string, unknown>;
  };
}
const visit = (load: (event: never) => unknown) =>
  load({ params: { actor: HANDLE }, url: app.page.url, locals: locals(), cookies } as never);

const communityPage = () => {
  at("");
  const community = { did: RIDERS, handle: HANDLE, about: { displayName: "Riders" } };
  const nothing = { self: null, tabProblem: null, editing: null, editProblem: null, bookmark: null, problem: null };
  const members = { members: [], membersNext: null, membersEarlier: false };
  const data = { community, tab: "public", cards: [], standing, shell: { signedIn: true }, ...nothing, ...members };
  return render(Page, { props: { data, form: null } as never }).body;
};
async function joinPage(form: unknown = null): Promise<string> {
  const data = await visit(loadJoin as never);
  return render(JoinPage, { props: { data, form } as never }).body;
}
async function settingsPage(form: unknown = null): Promise<string> {
  const data = await visit(loadSettings as never);
  return render(SettingsPage, { props: { data, form } as never }).body;
}
/** What the page's fields hold, and none of the rest of its words. */
const fields = (html: string) =>
  [...html.matchAll(/<textarea[^>]*>([\s\S]*?)<\/textarea>|<input[^>]* value="([^"]*)"/g)]
    .map(([, area, input]) => area ?? input ?? "")
    .join("\n");

const MOVES = [
  [WALKERS, 409],
  ["http.not_found", 404],
  ["community.unreachable", 503],
] as const;

test.each([
  ["join", { status: "none", joinPolicy: "open", tabs: ["public"], admits: false }],
  ["withdraw", { status: "pending", joinPolicy: "approval", tabs: ["public"], admits: false }],
  ["leave", { status: "member", joinPolicy: "open", tabs: ["public", "members"], admits: false }],
] as const)("%s reaches the community its page showed, or none", async (name, stands) => {
  standing = stands;
  for (const [moved, status] of MOVES) {
    now = RIDERS;
    const html = communityPage();
    now = moved;
    expect(await send(pageActions[name] as Action, html, `/${name}`), moved).toMatchObject({ status });
  }
  expect(writes).toEqual([]);
  now = RIDERS;
  expect(await send(pageActions[name] as Action, communityPage(), `/${name}`)).toEqual({ changed: name });
  expect(writes).toEqual([[name === "join" ? "join" : "leave", RIDERS]]);
});

const ANSWERS: [string, string][] = [
  ["answer", "For the views"],
  ["answer", "Up north"],
];

test("answers reach the community that asked for them, or none, and never fill in another community's form", async () => {
  for (const [moved, status] of MOVES) {
    now = RIDERS;
    at("/join");
    const html = await joinPage();
    now = moved;
    expect(await send(joinActions.default as Action, html, "", ANSWERS), moved).toMatchObject({ status });
  }
  expect(writes).toEqual([]);
});

test.each([
  ["is in neither", { status: "none", joinPolicy: "approval", tabs: ["public"], admits: false }],
  ["is in the other one", { status: "member", joinPolicy: "approval", tabs: ["public"], admits: false }],
])("who %s is told, and shown the answers to copy beside no question of the other community", async (_, other) => {
  at("/join");
  const html = await joinPage();
  now = WALKERS;
  const refused = await send(joinActions.default, html, "", ANSWERS);
  standing = other;
  const shown = await joinPage(refused.data);
  expect(shown).toContain("This address belongs to another community now");
  for (const kept of ["Why join?", "For the views", "Where do you ride?", "Up north"]) expect(shown).toContain(kept);
  expect(shown).not.toContain("Why walk?");
  expect(shown).not.toContain("<form");
});

const MANAGES = { status: "member", joinPolicy: "approval", tabs: ["public", "members", "admins"], admits: true };
const RULES: [string, string][] = [
  ["ruleTitle", "Lights at night"],
  ["ruleText", "Front and back."],
  ["question", "Which bike?"],
];

test("settings reach the community their page showed, or none, also for who manages the other one", async () => {
  standing = MANAGES;
  const post = [
    ["joinPolicy", [["joinPolicy", "open"]]],
    ["joinForm", RULES],
  ] as [string, [string, string][]][];
  for (const [name, typed] of post)
    for (const [moved, status] of MOVES) {
      now = RIDERS;
      at("/settings");
      const html = await settingsPage();
      now = moved;
      expect(
        await send(settingsActions[name as "joinForm"] as Action, html, `/${name}`, typed),
        `${name} ${moved}`,
      ).toMatchObject({ status });
    }
  expect(writes).toEqual([]);
  now = RIDERS;
  at("/settings");
  await send(settingsActions.joinForm, await settingsPage(), "/joinForm", RULES);
  at("/settings");
  await send(settingsActions.joinPolicy, await settingsPage(), "/joinPolicy", [["joinPolicy", "open"]]);
  expect(writes).toEqual([
    ["form", RIDERS, { rules: [{ title: "Lights at night", text: "Front and back." }], questions: ["Which bike?"] }],
    ["policy", RIDERS, "open"],
  ]);
});

test.each([
  ["manages both", MANAGES],
  ["manages only the first", { status: "none", joinPolicy: "open", tabs: ["public"], admits: false }],
])("who %s is shown the rules and questions to copy, and no form of the other community", async (_, other) => {
  standing = MANAGES;
  at("/settings");
  const html = await settingsPage();
  now = WALKERS;
  const refused = await send(settingsActions.joinForm, html, "/joinForm", RULES);
  standing = other;
  const shown = await settingsPage(refused.data);
  expect(shown).toContain("This address belongs to another community now");
  for (const kept of ["Lights at night", "Front and back.", "Which bike?"]) expect(shown).toContain(kept);
  expect(shown).not.toContain("Why walk?");
  expect(shown).not.toContain("<form");
});

test("a request goes with the questions its answers were written under", async () => {
  at("/join");
  const html = await joinPage();
  await send(joinActions.default, html, "", ANSWERS);
  expect(writes).toEqual([
    ["ask", RIDERS, { questions: ["Why join?", "Where do you ride?"], answers: ["For the views", "Up north"] }],
  ]);
});

test("the longest questions and answers allowed, in any script, fit what the route takes", async () => {
  // 120 characters of 10 bytes each, the most the join form's lexicon allows; and 250 of 3, the most the page's fields do.
  const long = Array.from({ length: 5 }, (_, index) => `${index}${"𠮷\u0301\u0301\u0301".repeat(119)}`);
  questions[RIDERS] = long;
  const answers = Array.from({ length: 5 }, () => "界".repeat(250));
  at("/join");
  await send(
    joinActions.default,
    await joinPage(),
    "",
    answers.map((answer) => ["answer", answer]),
  );
  expect(writes).toEqual([["ask", RIDERS, { questions: long, answers }]]);
  expect(size).toBeLessThan(ROUTES["/(app)/communities/[actor=actor]/join"].maxBody ?? 0);
});

test("after the questions changed, an answer stays with its own question, and one to a question gone is kept apart", async () => {
  at("/join");
  const html = await joinPage();
  questions[RIDERS] = ["Can you ride at night?", "Why join?"];
  app.accounts.askToJoinCommunity = () => Promise.resolve({ ok: false, code: "community.questions_changed" });
  const refused = await send(joinActions.default, html, "", ANSWERS);
  expect(refused.status).toBe(409);
  const shown = await joinPage(refused.data);
  expect([...shown.matchAll(/<textarea[^>]*>([\s\S]*?)<\/textarea>/g)].map(([, value]) => value)).toEqual([
    "",
    "For the views",
  ]);
  expect(fields(shown)).not.toContain("Up north");
  expect(shown).toContain("Where do you ride?");
  expect(shown).toContain("Up north");
});

test("a form that names no community is refused, and fills in no form of the one shown now", async () => {
  at("/join");
  const unnamed = (html: string) => html.replaceAll(`community=${RIDERS}`, "");
  const asked = await send(joinActions.default, unnamed(await joinPage()), "", ANSWERS);
  expect(asked).toMatchObject({ status: 409 });
  expect(await joinPage(asked.data)).not.toContain("<form");
  standing = MANAGES;
  at("/settings");
  const saved = await send(settingsActions.joinForm, unnamed(await settingsPage()), "/joinForm", RULES);
  expect(saved).toMatchObject({ status: 409 });
  expect(await settingsPage(saved.data)).not.toContain("<form");
  expect(writes).toEqual([]);
});

test("while nobody says how people join, a manager's saves write nothing about it, and the rest still works", async () => {
  standing = { ...MANAGES, joinPolicy: undefined };
  at("/settings");
  const html = await settingsPage();
  if (html.includes("/joinPolicy")) await send(settingsActions.joinPolicy, html, "/joinPolicy");
  expect(writes).toEqual([]);
  expect(html).toContain("can't tell how people join");
  at("/settings");
  expect(await send(settingsActions.joinForm as Action, html, "/joinForm", RULES)).toEqual({ formSaved: true });
  expect(writes).toHaveLength(1);
});

test("Join is offered only by a community known to be open", () => {
  const offers = (joinPolicy?: string) => {
    standing = { status: "none", tabs: ["public"], admits: false, ...(joinPolicy === undefined ? {} : { joinPolicy }) };
    return communityPage();
  };
  expect(offers("open")).toContain("&amp;/join");
  for (const policy of ["approval", "invite", undefined]) expect(offers(policy), policy).not.toContain("&amp;/join");
  expect(offers()).toContain("can't tell how this community takes new members");
});

const wrote = (html: string) =>
  [...html.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g)].map(([, label, text]) => [label, text]);
test.each([
  ["two equal questions became one", ["Why?", "Why?"], ["Why?"], ["one"], [["Why?", "two"]]],
  ["one question is asked twice now", ["Why?", "Where?"], ["Why?", "Why?"], ["one", ""], [["Where?", "two"]]],
  ["the order changed", ["Why?", "Where?", "Why?"], ["Where?", "Why?", "Why?"], ["two", "one", "three"], []],
  [
    "all are others",
    ["Why?", "Why?"],
    ["Who?"],
    [""],
    [
      ["Why?", "one"],
      ["Why?", "two"],
    ],
  ],
])("%s: each answer shows once, under its own question or to copy", async (_, before, after, filled, kept) => {
  questions[RIDERS] = before;
  at("/join");
  const html = await joinPage();
  questions[RIDERS] = after;
  app.accounts.askToJoinCommunity = () => Promise.resolve({ ok: false, code: "community.questions_changed" });
  const typed = ["one", "two", "three"].slice(0, before.length).map((each): [string, string] => ["answer", each]);
  const shown = await joinPage((await send(joinActions.default, html, "", typed)).data);
  expect([...shown.matchAll(/<textarea[^>]*>([\s\S]*?)<\/textarea>/g)].map(([, value]) => value)).toEqual(filled);
  expect(wrote(shown)).toEqual(kept);
});
