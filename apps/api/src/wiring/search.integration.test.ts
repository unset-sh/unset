// People search as the API wires it (search.ts): the index over real Postgres proposes, and the identity resolver says
// what each account is called now.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { didDocument, identityOver, plcAnswering } from "../libs/atproto/identity.fake.ts";
import { createAppviewIndex } from "../libs/postgres/appview-index.ts";
import { startTestPostgres, type TestPostgres } from "../libs/postgres/test-database.ts";
import { wireSearch } from "./search.ts";

const PEOPLE = {
  kept: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", indexed: "heron.unset.ac", now: "heron.unset.ac", name: "Ada" },
  renamed: {
    did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
    indexed: "heron-old.unset.ac",
    now: "wren.unset.ac",
    name: "Bea",
  },
  renamedByName: {
    did: "did:plc:cccccccccccccccccccccccc",
    indexed: "heron-two.unset.ac",
    now: "finch.unset.ac",
    name: "Heron",
  },
  unverified: { did: "did:plc:dddddddddddddddddddddddd", indexed: "heron-lost.unset.ac", now: undefined, name: "Dee" },
};
const everyone = Object.values(PEOPLE);
let postgres: TestPostgres;
let search: ReturnType<typeof wireSearch>["routes"]["searchPeople"];

beforeAll(async () => {
  postgres = await startTestPostgres();
  const database = await postgres.migratedDatabase();
  for (const { did, indexed, name } of everyone)
    await postgres.sql(
      database,
      `INSERT INTO appview.account (did, handle, active, status) VALUES ('${did}', '${indexed}', true, 'active');
       INSERT INTO appview.record (did, collection, rkey, cid, rev, value)
         VALUES ('${did}', 'sh.unset.actor.profile', 'self', 'bafy', '3n3pfgfshrz2d', '{"displayName":"${name}"}')`,
    );
  const documents = plcAnswering((did) => {
    const person = everyone.find((each) => each.did === did);
    return person && didDocument(did, "https://pds.example", person.now === undefined ? [] : [person.now]);
  });
  const identity = identityOver({
    fetch: documents,
    txt: (name) => {
      const holder = everyone.find(({ now }) => `_atproto.${now}` === name);
      return Promise.resolve(holder === undefined ? null : [`did=${holder.did}`]);
    },
  });
  search = wireSearch({
    config: {},
    appview: createAppviewIndex(await postgres.connectAs(database, "backend", 2)),
    identity,
    covers: (pds: URL) => pds.hostname === "pds.example",
  } as never).routes.searchPeople;
});
afterAll(() => postgres.stop());

const found = async (words: string) => {
  const { people } = await search(words, [], 1, "updated");
  return people.map(({ did, handle }) => [did, handle]).toSorted();
};

test("a handle someone no longer has does not find them; the words in their name still do", async () => {
  expect(await found("heron")).toEqual([
    [PEOPLE.kept.did, "heron.unset.ac"],
    [PEOPLE.renamedByName.did, "finch.unset.ac"],
  ]);
  // Handles are not case sensitive (atproto.com/specs/handle).
  expect(await found("HERON.unset.ac")).toEqual([[PEOPLE.kept.did, "heron.unset.ac"]]);
});
