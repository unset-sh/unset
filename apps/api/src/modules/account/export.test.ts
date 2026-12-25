import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { exportMember, pluginSpacesOf, SPACE_COLLECTIONS, spacesOf, type ExportPorts } from "./export.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

test("a space is read where its PDS names it; one that refuses or fails is unavailable, a missing one empty", async () => {
  const asked: string[] = [];
  const PRIVATE = `at:space/${DID}/sh.unset.space.private/3n3nuu23k2l2d`;
  const spaces = await spacesOf(
    async (did, type) => {
      expect(did).toBe(DID);
      if (type === "sh.unset.space.private") return { spaces: [PRIVATE], whole: true };
      if (type === "sh.unset.space.chosen") return { spaces: [], whole: true };
      return { spaces: [`at:space/${DID}/${type}/self`], whole: true };
    },
    async (viewer, space, repo, collection) => {
      asked.push(`${space} ${collection}`);
      expect([viewer, repo]).toEqual([DID, DID]);
      if (space.includes("followers")) return { ok: false, reason: "forbidden" };
      if (space.includes("friends")) throw new Error("down");
      if (collection === "community.lexicon.bookmarks.bookmark")
        return { ok: true, records: [{ rkey: "b", value: { n: 1 } }] };
      return { ok: false, reason: "not_found" };
    },
    DID,
  );
  expect(spaces).toEqual([
    {
      space: "sh.unset.space.private/3n3nuu23k2l2d",
      available: true,
      records: [{ collection: "community.lexicon.bookmarks.bookmark", rkey: "b", value: { n: 1 } }],
    },
    { space: "sh.unset.space.followers/self", available: false },
    { space: "sh.unset.space.friends/self", available: false },
    { space: "sh.unset.space.chosen", available: true, records: [] },
  ]);
  expect(asked).toContain(`${PRIVATE} community.lexicon.bookmarks.bookmark`);
  expect(asked.some((line) => line.includes("chosen"))).toBe(false);
  expect(Object.values(SPACE_COLLECTIONS).flat()).not.toContain("sh.unset.chat.keyBackup");
});

test("two spaces of one type are both in it, each under its own name, and a list cut short says so beside them", async () => {
  const type = "sh.unset.space.chosen";
  const spaces = await spacesOf(
    async (_did, asked) =>
      asked === type
        ? { spaces: [`at:space/${DID}/${type}/work`, `at:space/${DID}/${type}/self`], whole: false }
        : { spaces: [], whole: true },
    async (_viewer, space, repo, collection) =>
      collection === "sh.unset.card" && repo === DID
        ? { ok: true, records: [{ rkey: "same", value: { of: space } }] }
        : { ok: false, reason: "not_found" },
    DID,
  );
  const held = (key: string) => ({
    space: `${type}/${key}`,
    available: true,
    records: [{ collection: "sh.unset.card", rkey: "same", value: { of: `at:space/${DID}/${type}/${key}` } }],
  });
  expect(spaces.filter((each) => each.space.startsWith(type))).toEqual([
    held("work"),
    held("self"),
    { space: type, available: false },
  ] as never);
});

test("a space whose PDS cannot say where it is, is unavailable", async () => {
  const spaces = await spacesOf(
    async () => ({ spaces: [], whole: false }),
    async () => ({ ok: true, records: [] }),
    DID,
  );
  expect(spaces.every((space) => !space.available)).toBe(true);
});

test("each plugin's space is a space of the export, and when one cannot be read the export says so", async () => {
  const kept = [{ key: "notes:did:web:example.com", values: { "k.a": { n: 1 }, settings: { quiet: true } } }];
  expect(await pluginSpacesOf(async () => ({ kept, more: false }), DID)).toEqual([
    {
      space: "sh.unset.space.plugin/notes:did:web:example.com",
      available: true,
      records: [
        { collection: "sh.unset.plugin.value", rkey: "k.a", value: { n: 1 } },
        { collection: "sh.unset.plugin.value", rkey: "settings", value: { quiet: true } },
      ],
    },
  ]);
  const more = await pluginSpacesOf(async () => ({ kept, more: true }), DID);
  expect(more).toHaveLength(2);
  expect(more[1]).toEqual({ space: "sh.unset.space.plugin", available: false });
  const cut = [{ key: "notes:did:web:example.com", values: { "k.a": { n: 1 } }, whole: false as const }, ...kept];
  const [part, missing, whole, ...rest] = await pluginSpacesOf(async () => ({ kept: cut, more: false }), DID);
  expect([part, whole]).toMatchObject([
    { available: true, records: [{ rkey: "k.a" }] },
    { available: true, records: [{ rkey: "k.a" }, { rkey: "settings" }] },
  ]);
  expect(missing).toEqual({ space: "sh.unset.space.plugin/notes:did:web:example.com", available: false });
  expect(rest).toEqual([]);
  const away = () => Promise.reject(new Error("away"));
  expect(await pluginSpacesOf(away, DID)).toEqual([{ space: "sh.unset.space.plugin", available: false }]);
});

/** The browser that asks. */
const BROWSER = {
  id: crypto.randomUUID(),
  label: "Firefox on Linux",
  current: true,
  createdAt: new Date(0),
  lastActiveAt: new Date(0),
  address: null,
};
/** Ports of a member with nothing kept but their account. */
const nothing: ExportPorts = {
  sessions: async () => ({ ok: true, sessions: [] }),
  userOf: async () => "u",
  auth: async () => ({
    joinedAt: new Date(0),
    agreed: null,
    emailCheckedAt: null,
    securityEmail: null,
    authenticatorApp: false,
    passkeys: [],
    agentConsents: [],
  }),
  app: async () => ({
    notifications: [],
    notificationEvents: [],
    notificationSettings: [],
    searchAndAi: null,
    newMemberLimits: null,
    chat: null,
    communities: [],
    removals: [],
  }),
  plugins: async () => [],
  spaces: async () => [],
  chatServer: async () => null,
};

test("the file names each part that is missing, and none that is only empty", async () => {
  const missing = async (ports: Partial<ExportPorts>) => {
    const held = await exportMember({ ...nothing, ...ports }, DID, new Headers(), [BROWSER]);
    if (typeof held === "string") throw new Error(held);
    return held.coverage.incomplete.map(({ section, space }) => [section, space]);
  };
  const empty = { space: "sh.unset.space.friends", available: true, records: [] } as const;
  expect(await missing({ spaces: async () => [empty] })).toEqual([]);
  const spaces = async () => [
    empty,
    { space: "sh.unset.space.chosen/work", available: true, records: [] } as const,
    { space: "sh.unset.space.chosen/work", available: false } as const,
    { space: "sh.unset.space.chosen", available: false } as const,
  ];
  expect(await missing({ spaces, chatServer: async () => undefined })).toEqual([
    ["spaces", "sh.unset.space.chosen/work"],
    ["spaces", "sh.unset.space.chosen"],
    ["chatServer", null],
  ]);
});

test.each(["auth", "app", "plugins", "userOf", "sessions"] as const)(
  "there is no file when %s cannot be read",
  async (port) => {
    const down = () => Promise.reject(new Error("down"));
    await expect(exportMember({ ...nothing, [port]: down }, DID, new Headers(), [BROWSER])).rejects.toThrow("down");
  },
);

test("a chat server that does not answer is unavailable; no chat account is null", async () => {
  const ports = (chatServer: ExportPorts["chatServer"]): ExportPorts => ({ ...nothing, chatServer });
  const down = await exportMember(
    ports(() => Promise.reject(new Error("down"))),
    DID,
    new Headers(),
    [BROWSER],
  );
  const none = await exportMember(
    ports(async () => null),
    DID,
    new Headers(),
    [BROWSER],
  );
  expect(typeof down === "object" && down.chatServer).toEqual({ available: false });
  expect(typeof none === "object" && none.chatServer).toBeNull();
});

test("a member deleted while their copy is gathered gets none of it", async () => {
  let [signedIn, user] = [true, "u"];
  const ports: ExportPorts = {
    ...nothing,
    sessions: async () => (signedIn ? { ok: true, sessions: [] } : { ok: false, reason: "no_session" }),
    userOf: async () => user,
  };
  const during = (happens: () => void) =>
    exportMember({ ...ports, spaces: async () => (happens(), []) }, DID, new Headers(), [BROWSER]);
  expect(await during(() => undefined)).toMatchObject({ account: { did: DID } });
  expect(await during(() => (user = "another"))).toBe("no_session");
  user = "u";
  expect(await during(() => (signedIn = false))).toBe("no_session");
});

test("every record type is in the export, or is left out for a named reason", async () => {
  const elsewhere: Record<string, string> = {
    "sh.unset.actor.profile": "public: the PDS's own copy of the repo has it",
    "sh.unset.actor.style": "public: the PDS's own copy of the repo has it",
    "sh.unset.atgrp.joinForm": "public, in a community's repo",
    "sh.unset.gallery": "public: the PDS's own copy of the repo has it",
    "sh.unset.declaration": "public: the PDS's own copy of the repo has it",
    "sh.unset.chat.keyBackup": "a key",
    "sh.unset.graph.followRequest": "written into the other person's inbox",
    "sh.unset.graph.friendRequest": "written into the other person's inbox",
    "sh.unset.graph.notice": "written into the other person's inbox",
    "sh.unset.friendship.request": "written into the other person's inbox",
    "sh.unset.friendship.response": "written into the other person's inbox",
  };
  const lexicons = new URL("../../../../../packages/lexicons/lexicons/", import.meta.url).pathname;
  const types: string[] = [];
  for await (const file of new Bun.Glob("{sh,community}/**/*.json").scan(lexicons)) {
    const lexicon = (await Bun.file(lexicons + file).json()) as { id: string; defs: { main?: { type?: string } } };
    if (lexicon.defs.main?.type === "record") types.push(lexicon.id);
  }
  // What plugins stored is read by its own spaces (pluginSpacesOf), not by a collection of the member's.
  const exported = [...Object.values(SPACE_COLLECTIONS).flat(), "sh.unset.plugin.value"];
  expect(types.toSorted()).toEqual([...new Set([...exported, ...Object.keys(elsewhere)])].toSorted());
});
