// A member deletes a public card, and what becomes of it for a visitor: by what their PDS answers to the commit, and
// then through the page job's pass. The PDS is a stand-in that keeps records; visitors are served by an index that
// still has the card, as it does until Tap catches up. The change is recorded in Postgres.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { ReadAt } from "../../../shared/authz/index.ts";
import type { Did } from "../../../shared/identity/index.ts";
import { type CardMoves, setCardVisibility } from "../../../modules/page/card-visibility.ts";
import { finishPage } from "../../../modules/page/finish-narrowings.ts";
import type { Narrowings } from "../../../shared/documents/narrowing.ts";
import { saveOwnedPages } from "../../../shared/documents/own-documents.ts";
import { createProfileVisibility } from "../../../modules/profile/operations.ts";
import type { Fetch } from "../../egress/index.ts";
import type { AppviewIndex } from "../../postgres/appview-index.ts";
import { createPageNarrowings } from "../../postgres/page-narrowings.ts";
import type { Pool } from "../../postgres/pool.ts";
import { startTestPostgres, type TestPostgres } from "../../postgres/test-database.ts";
import { didDocument, identityOver, plcAnswering } from "../identity.fake.ts";
import { createPublicProfiles } from "../public-profile.ts";
import { createCardRepo } from "./card-repo.ts";
import { createPdsCall } from "./pds-call.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const READER = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb" as Did;
const CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const RKEY = "3jzfcijpj2z2a";
const REV = "3n3pfgfshrz2d";
const NOW = "2026-12-22T12:00:00.000Z";
const CARD = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Hello" } };
const PAGE = {
  $type: "sh.unset.actor.page",
  visibility: "public",
  cards: [{ uri: `at://${DID}/sh.unset.card/${RKEY}` }],
  createdAt: NOW,
};
const PROFILE = { $type: "sh.unset.actor.profile" };
const PUBLISHED = { "sh.unset.card": CARD, "sh.unset.actor.page": PAGE, "sh.unset.actor.profile": PROFILE } as const;

let postgres: TestPostgres;
let database: string;
let pool: Pool;
beforeAll(async () => {
  postgres = await startTestPostgres();
  database = await postgres.migratedDatabase();
  pool = await postgres.connectAs(database, "backend");
}, 60_000);
afterAll(() => postgres?.stop());
beforeEach(() => postgres.empty(database));

const NO_SCOPE = { "www-authenticate": 'DPoP error="insufficient_scope"' };
type Answer = () => Response;
const refusal = (error: string, status: number) => () => Response.json({ error, message: error }, { status });
const bare401 = () => new Response(null, { status: 401 });

type Write = { readonly $type: string; readonly collection: string; readonly rkey: string; readonly value?: unknown };

/** What is stored of the member's sign-in when a 401 has to be explained. */
type Credentials = "gone" | "remaining" | "unknown";
const credentialsRemain: Record<Credentials, () => Promise<boolean>> = {
  gone: async () => false,
  remaining: async () => true,
  unknown: () => Promise.reject(new Error("no database")),
};

/** A store on the member's PDS and their session on it. It does what it is asked, until told otherwise. */
function pds(credentials: Credentials, holding: Readonly<Record<string, unknown>>) {
  const records = new Map<string, unknown>(Object.entries(holding));
  let next: { readonly stores: boolean; readonly answer: Answer } | undefined;
  let [cardUnreadable, signInAway] = [false, false];
  const commit = (writes: readonly Write[]) => {
    for (const { $type, collection, value } of writes)
      if ($type.endsWith("#delete")) records.delete(collection);
      else records.set(collection, value);
    const results = writes.map(({ $type, collection, rkey }) => ({
      $type: `${$type}Result`,
      ...($type.endsWith("#delete") ? {} : { uri: `at://${DID}/${collection}/${rkey}`, cid: CID }),
    }));
    return Response.json({ commit: { cid: CID, rev: REV }, results });
  };
  const methods: Record<string, (url: URL, init: RequestInit) => Response | Promise<Response>> = {
    "com.atproto.sync.getLatestCommit": () => Response.json({ cid: CID, rev: REV }),
    "com.atproto.repo.getRecord": (url) => {
      const [collection, rkey] = [url.searchParams.get("collection") ?? "", url.searchParams.get("rkey") ?? ""];
      if (cardUnreadable && collection === "sh.unset.card") return new Response(null, { status: 429 });
      return records.has(collection)
        ? Response.json({ uri: `at://${DID}/${collection}/${rkey}`, cid: CID, value: records.get(collection) })
        : refusal("RecordNotFound", 400)();
    },
    "com.atproto.repo.listRecords": (url) => {
      const collection = url.searchParams.get("collection") ?? "";
      const uri = `at://${DID}/${collection}/${RKEY}`;
      return Response.json({
        records: records.has(collection) ? [{ uri, cid: CID, value: records.get(collection) }] : [],
      });
    },
    "com.atproto.repo.applyWrites": async (_url, init) => {
      const { writes } = (await new Response(init.body).json()) as { writes: Write[] };
      const planned = next;
      next = undefined;
      if (planned?.stores === false) return planned.answer();
      const done = commit(writes);
      return planned?.answer() ?? done;
    },
  };
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () => {
        if (signInAway) throw new TypeError("fetch failed");
        return {
          async fetchHandler(path: string, init: RequestInit) {
            const url = new URL(path, "https://pds.test");
            return (methods[url.pathname.slice("/xrpc/".length)] ?? refusal("MethodNotImplemented", 501))(url, init);
          },
        };
      },
    },
    attempt: (use) => use(),
    forgetGrant: async () => undefined,
    tokenSetRemains: credentialsRemain[credentials],
    log: { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined },
  });
  return {
    repo: createCardRepo(pdsCall),
    holdsCard: () => records.has("sh.unset.card"),
    /** How the next commit goes: whether the PDS carries it out, and what it answers. */
    nextCommit: (stores: boolean, answer: Answer) => {
      next = { stores, answer };
    },
    /** Whether the card's own record can be read. */
    cardReadable: (now: boolean) => {
      cardUnreadable = !now;
    },
    /** Whether the member's session can be restored. */
    signInAnswers: (now: boolean) => {
      signInAway = !now;
    },
  };
}

const staleIndex: AppviewIndex = {
  read: async (_did, collection) =>
    collection in PUBLISHED
      ? {
          state: "found",
          since: REV,
          live: true,
          cid: CID,
          rev: REV,
          value: PUBLISHED[collection as keyof typeof PUBLISHED],
        }
      : { state: "missing" },
  readAll: (did, collection, rkeys) => Promise.all(rkeys.map((rkey) => staleIndex.read(did, collection, rkey, true))),
  open: async (did, rkey, collections) => ({
    standing: "active",
    records: await Promise.all(collections.map((collection) => staleIndex.read(did, collection, rkey, true))),
  }),
  standing: async () => "active",
  people: async () => [],
};

/** A member with one public card, and nothing in their private space. */
function member(credentials: Credentials = "gone") {
  const theirs = pds(credentials, PUBLISHED);
  const narrowings = createPageNarrowings(pool);
  const space = pds(credentials, {}).repo;
  const moves: CardMoves = {
    stores: { public: theirs.repo, private: space },
    files: { read: async () => undefined },
    narrowings,
    withdraw: async () => true,
    expect: async () => true,
    now: () => NOW,
    held: () => true,
  };
  const pages = createProfileVisibility({
    active: async () => true,
    store: theirs.repo,
    facts: {
      readingNow: async () => NOW as ReadAt,
      recordProfileVisibility: async () => undefined,
      narrowProfileVisibility: async () => true,
    },
    narrowings,
    now: () => NOW,
  });
  const plc = plcAnswering(() => didDocument(DID, "https://pds.test"));
  /** Readers find the member's other records, such as their look, nowhere. */
  const fetch: Fetch = async (input, init) => {
    const found = await plc(input, init);
    return found.ok ? found : refusal("RecordNotFound", 400)();
  };
  const profiles = createPublicProfiles({
    fetch,
    identity: identityOver({ fetch }),
    index: staleIndex,
    covers: () => true,
    narrowings,
  });
  return {
    pds: theirs,
    /** `recorded` runs once the deletion is recorded, before anything of it is sent. */
    deleteCard: (recorded: () => void = () => undefined) => {
      const begin: Narrowings["begin"] = async (...asked) => {
        const row = await narrowings.begin(...asked);
        recorded();
        return row;
      };
      const moveInside = () => Promise.reject(new Error("no card has to move"));
      const readPicture = () => Promise.reject(new Error("no card shows a picture"));
      return saveOwnedPages(
        { public: theirs.repo, private: space, narrowings: { ...narrowings, begin }, moveInside, readPicture },
        DID,
        [{ rkey: RKEY, cid: CID, delete: true }],
        NOW,
      );
    },
    showToEveryone: () => setCardVisibility(moves, DID, RKEY, CID, null),
    /** One pass of the page job over the page. */
    finish: () =>
      finishPage(
        {
          moves,
          pages,
          publish: async () => true,
          owed: async () => false,
          active: () => Promise.resolve(true),
          dropAvatar: async () => ({ ok: true, dropped: false }),
        },
        DID,
      ),
    /** How many cards a visitor is shown. */
    shown: async () => {
      const read = await profiles.read(DID, READER);
      return read.ok && read.cards.length;
    },
    /** Where the card's change stands. */
    change: async () => (await narrowings.of(DID)).find(({ card }) => card === RKEY)?.state,
  };
}

test.each<[string, Answer, Credentials]>([
  ["a named 408", refusal("RequestTimeout", 408), "gone"],
  ["a 409 that is no swap", refusal("Conflict", 409), "gone"],
  ["a 429", refusal("RateLimitExceeded", 429), "gone"],
  ["a name no PDS documents", refusal("BadGateway", 400), "gone"],
  ["a documented name under another status", refusal("InvalidRequest", 422), "gone"],
  ["a refused swap under a 5xx", refusal("InvalidSwap", 502), "gone"],
  ["a bare 401, their credentials gone", bare401, "gone"],
  ["a bare 401, their credentials remaining", bare401, "remaining"],
])(
  "a card whose deletion landed and was answered with %s stays hidden, and the worker ends the change",
  async (_what, answer, credentials) => {
    const them = member(credentials);
    them.pds.nextCommit(true, answer);
    await them.deleteCard();
    expect([them.pds.holdsCard(), await them.shown()]).toEqual([false, 0]);
    expect(await them.finish()).toBe("done");
    expect([await them.change(), await them.shown()]).toEqual(["finished", 0]);
  },
);

test.each<[string, Answer, Credentials]>([
  ["a broken request", refusal("InvalidRequest", 400), "gone"],
  ["a missing scope", refusal("ScopeMissingError", 403), "gone"],
  ["a scope challenge", () => Response.json({ error: "Forbidden" }, { status: 403, headers: NO_SCOPE }), "gone"],
  ["an account it does not know", refusal("AccountNotFound", 403), "gone"],
  ["a deactivated account, their credentials remaining", refusal("AccountDeactivated", 401), "remaining"],
  ["a deactivated account, their credentials unknown", refusal("AccountDeactivated", 401), "unknown"],
])("a card whose deletion the PDS refused for %s stays hidden, and is the member's to answer", async (...row) => {
  const [, answer, credentials] = row;
  const refused = async () => {
    const them = member(credentials);
    them.pds.nextCommit(false, answer);
    await them.deleteCard();
    // The worker does not ask again what was refused.
    for (let pass = 0; pass < 2; pass += 1) {
      expect([them.pds.holdsCard(), await them.change(), await them.shown()]).toEqual([true, "conflict", 0]);
      expect(await them.finish()).toBe("done");
    }
    return them;
  };
  const again = await refused();
  expect((await again.deleteCard()).deleted).toHaveLength(1);
  await again.finish();
  expect([again.pds.holdsCard(), await again.change(), await again.shown()]).toEqual([false, "finished", 0]);
  const kept = await refused();
  expect(await kept.showToEveryone()).toMatchObject({ ok: true });
  await kept.finish();
  // The row stays for any other version from before the first deletion.
  expect([kept.pds.holdsCard(), await kept.change(), await kept.shown()]).toEqual([true, "finished", 1]);
});

test("a card whose deletion was refused for a head that moved is shown as before, as the save was refused whole", async () => {
  const them = member();
  them.pds.nextCommit(false, refusal("InvalidSwap", 400));
  expect((await them.deleteCard()).conflicts).toHaveLength(1);
  expect([them.pds.holdsCard(), await them.shown()]).toEqual([true, 1]);
  expect(await them.finish()).toBe("done");
  expect([await them.change(), await them.shown()]).toEqual([undefined, 1]);
});

test("a card whose deletion found the sign-in over stays hidden, and is deleted by itself after the next sign-in", async () => {
  const them = member("gone");
  them.pds.nextCommit(false, refusal("AccountDeactivated", 401));
  expect(await them.deleteCard()).toMatchObject({ deleted: [], stopped: "session_ended" });
  expect([them.pds.holdsCard(), await them.change(), await them.shown()]).toEqual([true, "moving", 0]);
  // The pass a sign-in runs.
  expect(await them.finish()).toBe("done");
  expect([them.pds.holdsCard(), await them.change(), await them.shown()]).toEqual([false, "finished", 0]);
});

test("a deletion that was never sent tells the member their PDS is out of reach, stays hidden, and is sent once it can", async () => {
  const them = member();
  const saved = await them.deleteCard(() => them.pds.signInAnswers(false));
  expect(saved).toMatchObject({ unsaved: [{ rkey: RKEY }], conflicts: [], stopped: "pds_unreachable" });
  // A deletion that did not get as far as the PDS is held to all the same (shared/documents/own-documents.ts).
  expect([them.pds.holdsCard(), await them.shown()]).toEqual([true, 0]);
  for (let pass = 0; pass < 3; pass += 1) {
    expect(await them.finish()).not.toBe("done");
    expect([them.pds.holdsCard(), await them.change(), await them.shown()]).toEqual([true, "moving", 0]);
  }
  them.pds.signInAnswers(true);
  expect(await them.finish()).toBe("done");
  expect([them.pds.holdsCard(), await them.change(), await them.shown()]).toEqual([false, "finished", 0]);
});

/** The member's deletion got no usable answer and did not land, and neither did the worker's one try after it. */
async function lostTwice() {
  const them = member();
  them.pds.nextCommit(false, bare401);
  await them.deleteCard();
  expect([await them.change(), await them.shown()]).toEqual(["moving", 0]);
  them.pds.nextCommit(false, bare401);
  expect(await them.finish()).toBe("cards");
  expect([await them.change(), await them.shown()]).toEqual(["moving", 0]);
  return them;
}

test("a card whose deletion was lost stays hidden, and the worker deletes it", async () => {
  const them = member();
  them.pds.nextCommit(false, bare401);
  await them.deleteCard();
  expect(await them.finish()).toBe("done");
  expect([them.pds.holdsCard(), await them.change(), await them.shown()]).toEqual([false, "finished", 0]);
});

test("a card whose deletion the worker's own try got no answer to, and landed, is over", async () => {
  const them = member();
  them.pds.nextCommit(false, bare401);
  await them.deleteCard();
  them.pds.nextCommit(true, bare401);
  await them.finish();
  expect(await them.finish()).toBe("done");
  expect([them.pds.holdsCard(), await them.change(), await them.shown()]).toEqual([false, "finished", 0]);
});

test("a card whose deletion was lost twice stays hidden for the member to decide, and goes when they delete it again", async () => {
  const them = await lostTwice();
  await them.finish();
  expect([await them.change(), await them.shown()]).toEqual(["conflict", 0]);
  expect((await them.deleteCard()).deleted).toHaveLength(1);
  await them.finish();
  expect([them.pds.holdsCard(), await them.shown()]).toEqual([false, 0]);
});

test("a card whose deletion was lost twice is shown again once the member chooses everyone", async () => {
  const them = await lostTwice();
  await them.finish();
  expect(await them.showToEveryone()).toMatchObject({ ok: true });
  await them.finish();
  // What they opened stays on record: a later deletion ends that (docs/domains.md, "A repo put back to an earlier state").
  expect([await them.change(), await them.shown()]).toEqual(["finished", 1]);
});

test("a deleted card that cannot be read for a while stays hidden, and the change ends once it can", async () => {
  const them = member();
  them.pds.nextCommit(true, refusal("RequestTimeout", 408));
  await them.deleteCard();
  them.pds.cardReadable(false);
  await them.finish();
  expect([await them.change(), await them.shown()]).toEqual(["moving", 0]);
  them.pds.cardReadable(true);
  await them.finish();
  expect([await them.change(), await them.shown()]).toEqual(["finished", 0]);
});
