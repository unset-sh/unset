// Two admins save one community tab at the same moment, or one loses the turn in the middle of a save. The tab's page
// is one record and the group host takes no swap, so without a turn each the later page is written without the earlier
// save's card, which is then stored but on no page. The group host stands in, with an index and commits that keep what
// they are sent. Two connection pools in this one process take the locks, as two processes would; the locks are Postgres's.
// Fails, never skips, without Postgres.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { recordCid } from "@unset-sh/lexicons";
import { createPageLease } from "../shared/documents/page-lease.ts";
import { type Did, parseDid } from "../shared/identity/index.ts";
import { createTabStore } from "../libs/atproto/group-host/tab-store.ts";
import { GET_SPACE_BLOB, tabSpace } from "../libs/atproto/group-host/tabs.ts";
import type { PdsCall } from "../libs/atproto/pds/repo-record.ts";
import { sessionOver } from "../libs/atproto/pds/test-session.ts";
import { LockNamespace } from "../libs/postgres/lock.ts";
import { END_LEASES, endHolders } from "../libs/postgres/test-locks.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import type { Logger } from "../shared/log/index.ts";
import { wireTabLease } from "./communities.ts";
import { internalApi } from "../app.ts";
import { testDeps } from "../app-tests/test-deps/index.ts";

/** Nobody knows a server as ours, so nobody has to leave places for it. */
const NO_SHARE = {
  config: { SIGN_UP_SERVER: undefined },
  identity: { pdsOf: async () => new URL("https://pds.example") },
};

const silent: Logger = { info: () => {}, warn: () => {}, error: () => {}, logError: () => {} };
const ADA = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const BEA = parseDid("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;

let postgres: TestPostgres;
/** Two holders of locks, each with a connection pool of its own, as two processes of the API have. */
let leases: ReturnType<typeof createPageLease>[];
/** Ends the turns, as when their holder lost its connection; whoever asks next has one. */
let cutTurns: () => Promise<unknown>;
/** Ends every lease, as a sleep of their holder would. */
let sleepOutLeases: () => Promise<unknown>;
beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  sleepOutLeases = () => postgres.sql(database, END_LEASES);
  cutTurns = () => postgres.sql(database, endHolders(LockNamespace.pageAudience, `${GROUP} public`));
  // One after the other: the first gives the role its password for this run.
  const pools = [await postgres.connectAs(database, "backend"), await postgres.connectAs(database, "backend")];
  leases = pools.map((memberServerLockPool) => wireTabLease({ log: silent, memberServerLockPool, ...NO_SHARE }));
}, 60_000);
afterAll(() => postgres?.stop());

/** The admins' own servers, which sign for unset, but not to ask for a picture's file: their sign-in does not cover it. */
const pdsCall = (async (_ctx, _did, op) => {
  let lxm = "";
  const getServiceAuth = async (params: { lxm: string }) => {
    lxm = params.lxm;
    return { data: { token: "jwt" } };
  };
  const value = await op({ com: { atproto: { server: { getServiceAuth } } } } as never, undefined as never);
  return lxm === GET_SPACE_BLOB ? { kind: "scope_missing" } : { kind: "ok", value };
}) as PdsCall;

/**
 * The host's spaces: every record by its space and path. A commit takes a moment, as one over the network does. `asked`
 * is every write it was sent; `answer`, when it gives one, is the host's in place of doing the write.
 */
function groupHost(
  host: {
    readonly empty?: true;
    readonly answer?: (nsid: string, token: number) => Promise<Response | undefined>;
    /** The answer to a commit that landed, in place of the host's own. */
    readonly answered?: () => Response | undefined;
    readonly renewing?: () => Promise<unknown>;
  } = {},
) {
  const asked: string[] = [];
  /** The collections listed whole. */
  const listed: string[] = [];
  let tokens = 0;
  const records = new Map<string, { value: unknown; cid: string }>();
  const fetch = async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const prefix = `${url.searchParams.get("space")}/${GROUP}/${url.searchParams.get("collection")}/`;
    if (host.empty === true) return Response.json({ error: "NotFound" }, { status: 400 });
    const one = url.searchParams.get("uri");
    if (one === null) listed.push(url.searchParams.get("collection") ?? "");
    const found = [...records].filter(([uri]) => (one === null ? uri.startsWith(prefix) : uri === one));
    return Response.json({ records: found.map(([uri, record]) => ({ uri, repo: GROUP, ...record })) });
  };
  const write = async (token: number, path: string, init: RequestInit) => {
    const nsid = path.replace("/xrpc/com.atproto.space.", "").replace(/\?.*/, "");
    asked.push(nsid);
    const answered = await host.answer?.(nsid, token);
    if (answered !== undefined) return answered;
    if (nsid !== "applyWrites") return Response.json({});
    const { space, writes } = JSON.parse(init.body as string) as {
      space: string;
      writes: { collection: string; rkey: string; value: Record<string, unknown> }[];
    };
    await Bun.sleep(100);
    const results = await Promise.all(
      writes.map(async ({ collection, rkey, value }) => {
        const [uri, cid] = [`${space}/${GROUP}/${collection}/${rkey}`, await recordCid(value)];
        records.set(uri, { value, cid });
        return { uri, cid };
      }),
    );
    return host.answered?.() ?? Response.json({ results });
  };
  const tabStores = leases.map((lease) =>
    createTabStore({
      url: new URL("https://groups.unset.test"),
      did: "did:web:groups.unset.test",
      pdsCall,
      fetch,
      asGroup: async () => {
        const token = (tokens += 1);
        if (token > 1) await host.renewing?.();
        return { ok: true, value: sessionOver(({ pathname }, init) => write(token, pathname, init)) };
      },
      stillHeld: lease.stillHeld,
    }),
  );
  /** The words of the cards the tab's page lists, as a reader finds them. */
  const shown = (tab: "public" | "members") => {
    const at = `${tabSpace(GROUP, tab)}/${GROUP}`;
    const page = records.get(`${at}/sh.unset.actor.page/self`)?.value as { cards: { uri: string }[] } | undefined;
    return (page?.cards ?? []).map(({ uri }) => {
      const card = records.get(`${at}/sh.unset.card/${uri.split("/").pop()}`)?.value;
      return (card as { content: { text: string } }).content.text;
    });
  };
  /** What another app that acts for the group stores at `path` on `tab`. */
  const elsewhere = async (tab: "public" | "members", path: string, value: Record<string, unknown>) =>
    void records.set(`${tabSpace(GROUP, tab)}/${GROUP}/${path}`, { value, cid: await recordCid(value) });
  const stored = (tab: "public" | "members", path: string) =>
    records.get(`${tabSpace(GROUP, tab)}/${GROUP}/${path}`)?.value;
  /** `admin` saves `document` on `tab` with the leases of pool `at`. */
  const save = async (admin: Did, at: 0 | 1, tab: "public" | "members", document: object) => {
    const api = internalApi(
      testDeps({
        sessions: { current: async () => ({ did: admin, expiresAt: new Date() }) },
        authorizer: { may: () => Promise.resolve("allow") },
        communities: async () => ({ ok: true, community: { did: GROUP, handle: "riders.c.unset.test" } }),
        tabStore: tabStores[at] as (typeof tabStores)[number],
        tabLease: leases[at] as (typeof leases)[number],
        images: {
          ...testDeps().images,
          draft: () =>
            Promise.resolve({ webp: new Uint8Array([82, 73, 70]), width: 640, height: 480, saved: async () => {} }),
        },
      }),
    );
    const response = await api.handle(
      new Request(`http://backend/communities/riders.c.unset.test/tabs/${tab}/documents`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ documents: [document] }),
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as {
      saved: { rkey: string; cid: string }[];
      conflicts: unknown[];
      unsaved: unknown[];
      stopped?: string;
    };
  };
  return { save, shown, asked, listed, elsewhere, stored };
}

const PICTURE = "bafkreih4j5i765zcp45qgcgt4eprrhjytufkk6xtshmulofcf7tju7dlum";
const newCard = (key: string, text: string) => ({ rkey: "", cid: "", key, text });

test("a picture the tab has already is not stored twice, and only a save with a picture lists them", async () => {
  const image = { $type: "blob", ref: { $link: PICTURE }, mimeType: "image/webp", size: 3 };
  const { save, asked, listed, elsewhere, stored } = groupHost({
    answer: async (nsid) => (nsid.endsWith("uploadBlob") ? Response.json({ blob: image }) : undefined),
  });
  await elsewhere("public", "sh.unset.embed.image/3jzfcijpj2z2i", {
    $type: "sh.unset.embed.image",
    image,
    aspectRatio: { width: 640, height: 480 },
    createdAt: "2026-12-10T12:00:00.000Z",
  });
  expect((await save(ADA, 0, "public", newCard("3jzfcijpj2z2a", "Words"))).saved).toHaveLength(1);
  expect(listed).not.toContain("sh.unset.embed.image");
  const draft = "8f9c2b1e-3d4a-4b5c-9e6f-7a8b9c0d1e2f";
  const content = { kind: "pictures", images: [{ draft, alt: "Ride" }] };
  expect((await save(ADA, 0, "public", { rkey: "", cid: "", key: "3jzfcijpj2z2b", content })).saved).toHaveLength(1);
  expect(asked.filter((nsid) => nsid.endsWith("uploadBlob"))).toHaveLength(1);
  expect(JSON.stringify(stored("public", "sh.unset.card/3jzfcijpj2z2b"))).toContain(
    "sh.unset.embed.image/3jzfcijpj2z2i",
  );
});

test("each admin's new card is on the tab's page, though both were saved at once over two connection pools", async () => {
  const { save, shown } = groupHost();
  const answers = await Promise.all([
    save(ADA, 0, "public", newCard("3jzfcijpj2z2a", "Ada's")),
    save(BEA, 1, "public", newCard("3jzfcijpj2z2b", "Bea's")),
    save(ADA, 1, "members", newCard("3jzfcijpj2z2c", "Members'")),
  ]);
  expect(answers.map(({ saved }) => saved.length)).toEqual([1, 1, 1]);
  expect(shown("public").toSorted()).toEqual(["Ada's", "Bea's"]);
  expect(shown("members")).toEqual(["Members'"]);
});

test("a save that arrives late, its process having slept, leaves a newer one on the tab's page", async () => {
  const [left, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const { save, shown } = groupHost({
    answer: async (nsid, token) => {
      if (nsid !== "applyWrites" || token !== 1) return undefined;
      left.resolve();
      await arrives.promise;
      return undefined;
    },
  });
  const late = save(ADA, 0, "public", newCard("3jzfcijpj2z2a", "Ada's"));
  await left.promise;
  await sleepOutLeases();
  const newer = save(BEA, 1, "public", newCard("3jzfcijpj2z2b", "Bea's"));
  await Promise.race([newer, Bun.sleep(1_500)]);
  arrives.resolve();
  expect((await Promise.all([late, newer])).map(({ saved }) => saved.length)).toEqual([1, 1]);
  expect(shown("public").toSorted()).toEqual(["Ada's", "Bea's"]);
});

test("one of two admins who edit the same card at once saves it, and the other is told of the conflict", async () => {
  const { save, shown } = groupHost();
  const [card] = (await save(ADA, 0, "public", newCard("3jzfcijpj2z2a", "First"))).saved;
  const edit = (text: string) => ({ rkey: card?.rkey, cid: card?.cid, text });
  const [ada, bea] = await Promise.all([
    save(ADA, 0, "public", edit("Ada's words")),
    save(BEA, 1, "public", edit("Bea's words")),
  ]);
  const [won, lost, words] = ada.saved.length === 1 ? [ada, bea, "Ada's words"] : [bea, ada, "Bea's words"];
  expect(won).toMatchObject({ saved: [{ rkey: card?.rkey }], conflicts: [] });
  expect(lost).toMatchObject({ saved: [], conflicts: [{ rkey: card?.rkey, index: 0 }] });
  expect(shown("public")).toEqual([words]);
});

test("a card another app changed since the editor opened it is a conflict, and its new words stay", async () => {
  const { save, shown, elsewhere, stored } = groupHost();
  const [card] = (await save(ADA, 0, "public", newCard("3jzfcijpj2z2a", "First"))).saved;
  const path = `sh.unset.card/${card?.rkey}`;
  const before = stored("public", path) as { content: object };
  await elsewhere("public", path, { ...before, content: { ...before.content, text: "Another app's" } });
  const answer = await save(ADA, 0, "public", { rkey: card?.rkey, cid: card?.cid, text: "Over it" });
  expect(answer).toMatchObject({ saved: [], conflicts: [{ rkey: card?.rkey, index: 0 }] });
  expect(shown("public")).toEqual(["Another app's"]);
});

test("a text saved by an admin who cannot be shown the tab's pictures leaves every picture as it is", async () => {
  const { save, shown, elsewhere, stored } = groupHost();
  const [text] = (await save(ADA, 0, "members", newCard("3jzfcijpj2z2a", "First"))).saved;
  const image = {
    $type: "sh.unset.embed.image",
    image: { $type: "blob", ref: { $link: PICTURE }, mimeType: "image/webp", size: 9 },
    aspectRatio: { width: 1, height: 1 },
    createdAt: "2026-12-01T12:00:00.000Z",
  };
  const [IMAGE, CARD] = ["sh.unset.embed.image/3jzfcijpj2z2i", "sh.unset.card/3jzfcijpj2z2p"];
  const use = { uri: `at://${GROUP}/${IMAGE}`, cid: await recordCid(image) };
  const withPicture = {
    ...(stored("members", `sh.unset.card/${text?.rkey}`) as object),
    content: { $type: "sh.unset.md.defs#document", text: `Ride ![](${use.uri})`, images: [{ image: use, alt: "" }] },
  };
  await elsewhere("members", IMAGE, image);
  await elsewhere("members", CARD, withPicture);
  const page = stored("members", "sh.unset.actor.page/self") as { cards: object[] };
  const cards = [...page.cards, { uri: `at://${GROUP}/${CARD}` }];
  await elsewhere("members", "sh.unset.actor.page/self", { ...page, cards });

  const edit = { rkey: text?.rkey, cid: text?.cid, text: "Second" };
  expect(await save(ADA, 0, "members", edit)).toMatchObject({ saved: [{ rkey: text?.rkey }], conflicts: [] });
  expect(shown("members")).toEqual(["Second", `Ride ![](${use.uri})`]);
  expect(stored("members", CARD)).toEqual(withPicture);
  expect(stored("members", IMAGE)).toEqual(image);
});

test("a save keeps what another app wrote beside it: fields it does not know, and a broken entry", async () => {
  const { save, elsewhere, stored } = groupHost();
  const [card] = (await save(ADA, 0, "public", newCard("3jzfcijpj2z2a", "First"))).saved;
  const path = `sh.unset.card/${card?.rkey}`;
  const theirs = { ...(stored("public", path) as object), theirs: { kept: true } };
  await elsewhere("public", path, theirs);
  const broken = { uri: 7, theirs: "entry" };
  const page = stored("public", "sh.unset.actor.page/self") as { cards: object[] };
  await elsewhere("public", "sh.unset.actor.page/self", { ...page, theirs: "page", cards: [...page.cards, broken] });
  const edit = { rkey: card?.rkey, cid: await recordCid(theirs), text: "Second" };
  expect(await save(ADA, 0, "public", edit)).toMatchObject({ saved: [{ rkey: card?.rkey }] });
  expect(stored("public", path)).toMatchObject({ theirs: { kept: true }, content: { text: "Second" } });
  await save(BEA, 1, "public", newCard("3jzfcijpj2z2b", "Third"));
  expect(stored("public", "sh.unset.actor.page/self")).toMatchObject({
    theirs: "page",
    cards: [page.cards[0], broken, {}],
  });
});

test.each([
  { lands: true, name: "landed" },
  { lands: false, name: "did not land" },
])(
  "a save whose answer is lost and that $name is not called saved, and sent again makes no second card",
  async ({ lands }) => {
    let lost = true;
    const host = groupHost({
      answer: async (nsid) => {
        if (nsid !== "applyWrites" || !lost || lands) return undefined;
        return new Response("", { status: 503 });
      },
      answered: () => (lost && lands ? new Response("", { status: 503 }) : undefined),
    });
    const card = newCard("3jzfcijpj2z2a", "Ada's");
    expect(await host.save(ADA, 0, "public", card)).toMatchObject({
      saved: [],
      conflicts: [{ rkey: "", index: 0 }],
    });
    expect(host.shown("public")).toEqual(lands ? ["Ada's"] : []);
    lost = false;
    const again = await host.save(ADA, 0, "public", card);
    expect(again.saved).toHaveLength(lands ? 0 : 1);
    expect(host.shown("public")).toEqual(["Ada's"]);
  },
);

const refused = () => Response.json({ error: "InsufficientScope" }, { status: 403 });

test.each([
  {
    name: "while the host refuses the commit",
    host: { answer: async (nsid: string) => (nsid === "applyWrites" ? (await cutTurns(), refused()) : undefined) },
    sent: ["applyWrites"],
    // The host refused these cards, turn or no turn, and there was nothing left to stop.
    stopped: undefined,
  },
  {
    name: "while a new token is asked for, after the tab's space was made",
    host: { empty: true as const, renewing: () => cutTurns() },
    sent: ["createSpace"],
    stopped: "pds_unreachable",
  },
])("an admin who loses the turn $name writes nothing more", async ({ host, sent, stopped }) => {
  const { save, shown, asked } = groupHost(host);
  const answer = await save(ADA, 0, "public", newCard("3jzfcijpj2z2a", "Ada's"));
  expect(asked).toEqual([...sent]);
  expect(answer).toMatchObject({ saved: [], conflicts: [], unsaved: [{ rkey: "", index: 0 }] });
  expect(answer.stopped).toBe(stopped);
  expect(shown("public")).toEqual([]);
});
