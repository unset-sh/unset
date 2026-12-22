// A member deletes a public card and the PDS's answer to the commit does not say what became of it. The PDS is a
// stand-in that keeps records; readers are served by an index that still has the card, as it does until Tap catches up.
import { expect, test } from "bun:test";
import type { Did } from "../../../domains/identity/index.ts";
import type { Narrowing, Narrowings } from "../../../domains/page/narrowing.ts";
import { saveOwnedPages } from "../../../domains/page/own-documents.ts";
import type { Fetch } from "../../egress/index.ts";
import type { AppviewIndex } from "../../postgres/appview-index.ts";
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
const PUBLISHED = { "sh.unset.card": CARD, "sh.unset.actor.page": PAGE } as const;

const NO_SCOPE = { "www-authenticate": 'DPoP error="insufficient_scope"' };
type Answer = () => Response;
const refusal = (error: string, status: number) => () => Response.json({ error, message: error }, { status });

/** The member's PDS: it carries out a commit when `stores`, and then gives `answer` to it. */
function pds(stores: boolean, answer: Answer) {
  const records = new Map<string, unknown>(Object.entries(PUBLISHED));
  const methods: Record<string, (url: URL) => Response> = {
    "com.atproto.sync.getLatestCommit": () => Response.json({ cid: CID, rev: REV }),
    "com.atproto.repo.getRecord": (url) => {
      const [collection, rkey] = [url.searchParams.get("collection") ?? "", url.searchParams.get("rkey") ?? ""];
      return records.has(collection)
        ? Response.json({ uri: `at://${DID}/${collection}/${rkey}`, cid: CID, value: records.get(collection) })
        : refusal("RecordNotFound", 400)();
    },
    "com.atproto.repo.applyWrites": () => {
      if (stores) records.delete("sh.unset.card");
      return answer();
    },
  };
  const { pdsCall } = createPdsCall({
    client: {
      restore: async () => ({
        async fetchHandler(path: string) {
          const url = new URL(path, "https://pds.test");
          return (methods[url.pathname.slice("/xrpc/".length)] ?? refusal("MethodNotImplemented", 501))(url);
        },
      }),
    },
    attempt: (use) => use(),
    endSessions: async () => undefined,
    // The member signed out elsewhere meanwhile, so a 401 finds their tokens gone.
    tokenSetRemains: async () => false,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined },
  });
  return { repo: createCardRepo(pdsCall), records };
}

/** The changes to fewer people, kept in memory. */
function changes(): Narrowings {
  let kept: readonly Narrowing[] = [];
  return {
    of: async () => kept,
    begin: async (_did, ask) => {
      const row: Narrowing = { state: "moving", ...ask, version: "1", rev: null };
      kept = [row];
      return row;
    },
    update: async (_did, held, to) => {
      const row = { ...held, ...to };
      kept = [row];
      return row;
    },
    clear: async () => {
      kept = [];
    },
  };
}

const staleIndex: AppviewIndex = {
  read: async (_did, collection) =>
    collection in PUBLISHED
      ? { state: "found", cid: CID, rev: REV, value: PUBLISHED[collection as keyof typeof PUBLISHED] }
      : { state: "missing" },
  readAll: (did, collection, rkeys) => Promise.all(rkeys.map((rkey) => staleIndex.read(did, collection, rkey))),
  standing: async () => "active",
  people: async () => [],
};

/** The member deletes the card; then somebody else reads the page. */
async function deleteThenRead(stores: boolean, answer: Answer) {
  const { repo, records } = pds(stores, answer);
  const narrowings = changes();
  const noSpace = createCardRepo(async () => ({ kind: "scope_missing" }));
  await saveOwnedPages(
    { public: repo, private: noSpace, narrowings, moveInside: () => Promise.reject(new Error("no card has to move")) },
    DID,
    [{ rkey: RKEY, cid: CID, delete: true }],
    NOW,
  );
  const plc = plcAnswering(() => didDocument(DID, "https://pds.test"));
  /** Readers find the member's other records, such as their look, nowhere. */
  const fetch: Fetch = async (input, init) => {
    const found = await plc(input, init);
    return found.ok ? found : refusal("RecordNotFound", 400)();
  };
  const read = await createPublicProfiles({
    fetch,
    identity: identityOver({ fetch }),
    index: staleIndex,
    narrowings,
  }).read(DID, READER);
  return { kept: records.has("sh.unset.card"), shown: read.ok && read.cards.length };
}

test.each([
  ["a named 408", refusal("RequestTimeout", 408)],
  ["a 409 that is no swap", refusal("Conflict", 409)],
  ["a 429", refusal("RateLimitExceeded", 429)],
  ["a name no PDS documents", refusal("BadGateway", 400)],
  ["a documented name under another status", refusal("InvalidRequest", 422)],
  ["a refused swap under a 5xx", refusal("InvalidSwap", 502)],
  ["a bare 401", () => new Response(null, { status: 401 })],
])("a card whose deletion landed and was answered with %s stays hidden from readers", async (_what, answer) => {
  expect(await deleteThenRead(true, answer)).toEqual({ kept: false, shown: 0 });
});

test.each([
  ["a broken request", refusal("InvalidRequest", 400)],
  ["a head that moved", refusal("InvalidSwap", 400)],
  ["a missing scope", refusal("ScopeMissingError", 403)],
  ["a scope challenge", () => Response.json({ error: "Forbidden" }, { status: 403, headers: NO_SCOPE })],
  ["an account it does not know", refusal("AccountNotFound", 403)],
  ["a deactivated account", refusal("AccountDeactivated", 401)],
])("a card whose deletion the PDS refused for %s is shown as before", async (_what, answer) => {
  expect(await deleteThenRead(false, answer)).toEqual({ kept: true, shown: 1 });
});
