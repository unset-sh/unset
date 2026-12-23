// Two saves that make a card at one record key at the same moment, on a real PDS, as when a save is sent again while
// the first is still running: one card is stored, the page lists it once, and only the save that made it says so. No
// lock is held, as when a process lost it. The last test shows what the PDS itself answers to a create at a taken key.
// It runs as spaces.check.ts does, and fails, not skips, without the PDS. A community's group host is not covered: the
// environment has none.
import { describe, expect, test } from "bun:test";
import { Agent } from "@atproto/api";
import type { CardRepo } from "../../shared/documents/card-repo.ts";
import { type DocumentDraft, saveOwnedDocuments } from "../../shared/documents/own-documents.ts";
import { CARD_COLLECTION } from "../../shared/documents/public-page.ts";
import type { Did } from "../../shared/identity/index.ts";
import { agentOf, newAccount } from "./accounts.check.ts";
import { createCardRepo } from "./pds/card-repo.ts";
import type { PdsCall } from "./pds/repo-record.ts";
import { memberClient } from "./pds/repo-client.ts";
import { createSpaceCardRepo } from "./pds/space-repo.ts";

const KEY = "3jzfcijpj2z2k";
const NOW = "2026-12-22T12:00:00.000Z";
const ROUNDS = 5;

/**
 * A save's calls as the API makes them: a server error or no answer leaves the outcome open. `beforeWrite` runs when a
 * batch is about to leave for the PDS, after everything the save looks at first.
 */
const callsWith = (beforeWrite: () => Promise<void>) =>
  (async (_context, did, op) => {
    const real = agentOf(did);
    const fetchHandler = async (path: `/${string}`, init: RequestInit) => {
      if (/^\/xrpc\/com\.atproto\.(repo|space)\.applyWrites/.test(path)) await beforeWrite();
      return real.fetchHandler(path, init);
    };
    try {
      const agent = new Agent({ did, fetchHandler });
      return { kind: "ok", value: await op(agent, memberClient(agent, did)) };
    } catch (error) {
      const { status = 0, error: xrpcError = "" } = error as { status?: number; error?: string };
      return status >= 400 && status < 500
        ? { kind: "rejected", xrpcError, status }
        : { kind: "transient", code: "pds_unavailable" };
    }
  }) as PdsCall;
const pdsCall = callsWith(() => Promise.resolve());

/** For two saves: each batch waits until both are ready to be sent. */
function bothReady() {
  let waiting = 2;
  const both = Promise.withResolvers<void>();
  return () => {
    waiting -= 1;
    if (waiting === 0) both.resolve();
    return both.promise;
  };
}

const text = (words: string): DocumentDraft => ({ rkey: "", cid: "", key: KEY, text: words });
const skills = (item: string): DocumentDraft => ({
  rkey: "",
  cid: "",
  key: KEY,
  content: { kind: "skills", items: [item] },
});

/** What the store holds at the key, and how often the page lists it. */
async function stored(store: CardRepo, did: Did) {
  const [card, page] = [await store.loadCard(did, KEY), await store.loadPage(did)];
  const all = await store.listRecords(did, CARD_COLLECTION);
  if (!card.ok || !page.ok || !all.ok) throw new Error("not read back");
  const listed = (page.value as { cards?: { uri: string }[] } | null)?.cards ?? [];
  const { content } = card.value as { content: { text?: string; items?: unknown[] } };
  return { says: content.text ?? JSON.stringify(content.items), cards: all.records.length, listed: listed.length };
}

describe.each([
  ["the public repo", createCardRepo],
  ["the personal space", (calls: PdsCall) => createSpaceCardRepo(calls)],
])("two creates at one key, sent together, in %s", (_where, storeOver) => {
  const store = storeOver(pdsCall);
  test.each([
    ["the same words", text("Clay"), "Clay"],
    ["other words", text("Glaze"), "Glaze"],
    ["another kind of card", skills("Glaze"), "Glaze"],
  ])(
    "with %s: one card, listed once, and the other save is told it did not make it",
    async (_what, second, words) => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const { did } = await newAccount();
        const held = storeOver(callsWith(bothReady()));
        const answers = await Promise.all(
          [text("Clay"), second].map((edit) => saveOwnedDocuments(held, did, [edit], NOW)),
        );
        const winner = answers.findIndex(({ saved }) => saved.length === 1);
        const [won, lost] = [answers[winner], answers[1 - winner]];
        expect(won?.saved).toMatchObject([{ rkey: KEY, index: 0 }]);
        expect(lost?.saved).toEqual([]);
        expect([...(lost?.conflicts ?? []), ...(lost?.unsaved ?? [])]).toEqual([{ rkey: "", index: 0 }]);
        const found = await stored(store, did);
        expect(found).toMatchObject({ cards: 1, listed: 1 });
        expect(found.says).toContain(winner === 0 ? "Clay" : words);
      }
    },
    120_000,
  );

  test("a create at a key taken since it was read is a conflict, though the PDS only says it failed", async () => {
    const { did } = await newAccount();
    expect((await saveOwnedDocuments(store, did, [text("Clay")], NOW)).saved).toHaveLength(1);
    // The first look at the key finds nothing, as one made just before the other card was written does.
    let looks = 0;
    const late: CardRepo = {
      ...store,
      loadCard: async (...args) => {
        looks += 1;
        return looks === 1 ? { ok: false, failure: "not_found" } : store.loadCard(...args);
      },
    };
    expect(await saveOwnedDocuments(late, did, [text("Glaze")], NOW)).toMatchObject({
      saved: [],
      conflicts: [{ rkey: "", index: 0 }],
    });
    expect(await stored(store, did)).toEqual({ says: "Clay", cards: 1, listed: 1 });
  }, 60_000);
});
