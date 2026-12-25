// Every route that saves words a member shows to others puts them through the automatic text checks
// (shared/text-safety). A route that takes free text and is not listed here fails.
import { describe, expect, test } from "bun:test";
import { internalApi } from "../app.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { REASON_TYPES } from "../shared/reports/report.ts";
import { communityDefaults } from "./test-deps/communities.ts";
import { testDeps } from "./test-deps/index.ts";
import { problemOf } from "./test-deps/requests.ts";
import { LISTED_ADDRESS, LISTED_TERM, listedScreens } from "./test-deps/text-screens.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const HANDLE = "riders.c.unset.test";

/** The API for a signed-in member over ports that note each save in `saves`. */
function world() {
  const saves: string[] = [];
  const { textScreens, reports } = listedScreens();
  const app = internalApi(
    testDeps({
      sessions: {
        current: async () => ({ did: ME, expiresAt: new Date() }),
        viewer: async () => ({ did: ME, userId: "user" }),
      },
      authorizer: { may: async () => "allow" },
      trust: {
        allow: async () => "charged",
        refund: async () => undefined,
        newcomer: async () => false,
        mayMessage: async () => "ok",
      },
      textScreens,
      profiles: {
        edit: async (did, { avatar: _avatar, ...fields }) => {
          saves.push("profile");
          return { ok: true, profile: { did, cid: "bafyprofile", ...fields } };
        },
      },
      discoverability: {
        save: async (_who, value) => {
          saves.push("discoverability");
          return { ok: true, value: { title: "", description: "", ...value } };
        },
      },
      found: Object.assign(
        async () => {
          saves.push("community");
          return { ok: true, did: GROUP, handle: HANDLE } as const;
        },
        { handleDomain: async () => ".c.unset.test" },
      ),
      communities: async () => ({ ok: true, community: { did: GROUP, handle: HANDLE } }),
      membership: {
        ...communityDefaults.membership,
        standing: async () => ({
          ok: true,
          value: { status: "none", joinPolicy: "approval", admits: false, tabs: ["public"] },
        }),
        join: async () => {
          saves.push("join");
          return { ok: true, value: "pending" };
        },
      },
      joinForms: {
        read: async () => ({ ok: true, value: { rules: [], questions: ["Why join?"] } }),
        write: async () => {
          saves.push("join form");
          return { ok: true, value: null };
        },
      },
    }),
  );
  const send = (route: string, body: unknown) => {
    const [method = "", path = ""] = route.split(" ");
    return app.handle(
      new Request(`http://backend${path.replace(":actor", HANDLE)}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  };
  return { send, saves, reports };
}

const choices = { searchEngines: true, aiSearch: false };
const community = { name: "riders", displayName: "Riders" };
/** Each text a route saves on its own, with the body that holds `words` there. */
const TEXTS: readonly (readonly [route: string, text: string, body: (words: string) => unknown])[] = [
  ["PATCH /me/profile", "displayName", (words) => ({ cid: "", displayName: words })],
  ["PATCH /me/profile", "description", (words) => ({ cid: "", description: words })],
  ["PUT /me/discoverability", "title", (words) => ({ ...choices, title: words })],
  ["PUT /me/discoverability", "description", (words) => ({ ...choices, description: words })],
  ["POST /communities", "displayName", (words) => ({ ...community, displayName: words })],
  ["POST /communities", "description", (words) => ({ ...community, description: words })],
  ["PUT /communities/:actor/join-form", "a rule's title", (words) => ({ rules: [{ title: words }], questions: [] })],
  [
    "PUT /communities/:actor/join-form",
    "a rule's text",
    (words) => ({ rules: [{ title: "Rule", text: words }], questions: [] }),
  ],
  ["PUT /communities/:actor/join-form", "a question", (words) => ({ rules: [], questions: [words] })],
  ["PUT /me/communities/:actor", "an answer", (words) => ({ questions: ["Why join?"], answers: [words] })],
];

/** Routes that save cards, whose checks refuse each card by itself (own-documents.test.ts, own-pages.test.ts). */
const CARDS = ["PATCH /communities/:actor/tabs/:tab/documents", "PATCH /me/page/documents"];

/** Routes whose text no other member is shown as the sender's words, and what it is. */
const NOT_SHOWN: Readonly<Record<string, string>> = {
  "PATCH /me/style": "the version the choice was made over",
  "POST /auth/sign-in/atproto": "a handle to sign in with",
  "POST /auth/sign-in/atproto/callback": "what the authorization server sent back",
  "POST /me/agent-consents": "an app's request, by its codes",
  "POST /me/bookmarks": "the address of what is saved, for the member alone",
  "POST /me/bookmarks/removals": "the addresses of the member's own bookmarks",
  "POST /me/inbox/answers": "which request the member was shown, compared with the one that waits",
  "POST /me/link-previews": "an address to look up; the card made of it is checked when it is saved",
  "POST /me/plugins/:name/invoke": "a plugin's input; no plugin operation shows anyone else its words",
  "POST /reports": "a report, for the moderators",
  "POST /visitor-reports": "a report, for the moderators",
  "PUT /communities/:actor/avatar": "the version the choice was made over",
  "PUT /me/page/cards/:rkey/visibility": "the version the choice was made over; the card was checked when it was saved",
  "PUT /me/plugins/:name": "a plugin's author and operations",
  "PUT /me/plugins/:name/settings": "the member's own options for a plugin",
};
/** Services that call with a key of their own: chat's door, whose words are encrypted for us, and a member's data server. */
const OTHER_SERVICES = ["/chat-door/", "/xrpc/"];

describe("a text a member shows to others", () => {
  for (const [route, text, body] of TEXTS) {
    test(`${route}, ${text}: a listed address is not saved, and is reported`, async () => {
      const { send, saves, reports } = world();
      const response = await send(route, body(`see ${LISTED_ADDRESS}`));
      expect(response.status).toBe(400);
      expect(((await problemOf(response)) as { code: string }).code).toBe("content_refused");
      expect(saves).toEqual([]);
      expect(reports).toMatchObject([
        { subject: { kind: "account", did: ME }, reasonType: REASON_TYPES.childSafetyCsam, automated: true },
      ]);
      expect(reports[0]?.comment).not.toContain("blocked.example");
    });

    test(`${route}, ${text}: a listed term is saved, and is reported without its words`, async () => {
      const { send, saves, reports } = world();
      expect((await send(route, body(LISTED_TERM))).ok).toBe(true);
      await Bun.sleep(0);
      expect(saves).toHaveLength(1);
      expect(reports).toHaveLength(1);
      expect(reports[0]?.comment).not.toContain(LISTED_TERM);
    });

    test(`${route}, ${text}: other words are saved, and nothing is reported`, async () => {
      const { send, saves, reports } = world();
      expect((await send(route, body("see https://ok.example/"))).ok).toBe(true);
      await Bun.sleep(0);
      expect(saves).toHaveLength(1);
      expect(reports).toEqual([]);
    });
  }

  test("a profile's report names its record, a community's the community", async () => {
    const { send, reports } = world();
    await send("PATCH /me/profile", { cid: "", description: LISTED_TERM });
    await send("POST /communities", { ...community, description: LISTED_TERM });
    await Bun.sleep(0);
    expect(reports[0]?.subject).toEqual({
      kind: "record",
      uri: `at://${ME}/sh.unset.actor.profile/self`,
      cid: "bafyprofile",
    });
    expect(reports[1]?.subject).toEqual({ kind: "account", did: ME });
    expect(reports[1]?.comment).toContain("riders");
  });
});

type Schema = Readonly<Record<string, unknown>>;
/** Whether a body of this schema can hold words of the sender's own: a string with no set of values and no pattern. */
function takesText(schema: unknown): boolean {
  if (typeof schema !== "object" || schema === null) return false;
  if (Array.isArray(schema)) return schema.some(takesText);
  const { type, pattern, format, enum: values, const: only } = schema as Schema;
  if (type === "string") return [pattern, format, values, only].every((each) => each === undefined);
  return Object.values(schema).some(takesText);
}

test("every route that takes free text is checked, or listed here with who reads it", () => {
  const taking = internalApi(testDeps())
    .routes.filter(({ path }) => !OTHER_SERVICES.some((service) => path.startsWith(service)))
    .filter(({ hooks }) => takesText(((hooks ?? {}) as { body?: unknown }).body))
    .map(({ method, path }) => `${method} ${path}`);
  const listed = [...new Set(TEXTS.map(([route]) => route)), ...CARDS, ...Object.keys(NOT_SHOWN)];
  expect(taking.toSorted()).toEqual(listed.toSorted());
});
