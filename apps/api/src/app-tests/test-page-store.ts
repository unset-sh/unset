// A member's repo or space in memory, for tests of a page's saves and of its copies: it can refuse a write, do it and
// lose the answer, or fail to give the page.
import type { CardRepo } from "../shared/documents/card-repo.ts";
import type { DocumentWrite } from "../shared/documents/page-commit.ts";

const CARD = "sh.unset.card";
const PAGE = "sh.unset.actor.page";

export function pageStore(
  initialPage: unknown,
  initialCards: Record<string, unknown> = {},
  name = "",
  events: string[] = [],
) {
  let currentPage = initialPage;
  const cards = new Map(Object.entries(initialCards));
  const writes: DocumentWrite[][] = [];
  /** Each write of a card gives it another version. */
  const versions = new Map<string, number>();
  const cidOf = (rkey: string) => (versions.has(rkey) ? `c${versions.get(rkey)}` : "c");
  const controls = { failWrites: false, loseAnswers: false, unreadPages: 0, rev: "rev", onHead: () => {} };
  const repo: CardRepo = {
    latestCommit: () => {
      controls.onHead();
      return Promise.resolve({ ok: true, cid: controls.rev });
    },
    loadPage: () => {
      if (controls.unreadPages === 0) return Promise.resolve({ ok: true, value: currentPage });
      controls.unreadPages -= 1;
      return Promise.resolve({ ok: false, failure: "pds_unreachable" });
    },
    loadCard: (_did, rkey) =>
      Promise.resolve(
        cards.has(rkey) ? { ok: true, value: cards.get(rkey), cid: cidOf(rkey) } : { ok: false, failure: "not_found" },
      ),
    listRecords: (_did, collection) =>
      Promise.resolve({
        ok: true,
        records: collection === CARD ? [...cards].map(([rkey, value]) => ({ rkey, value, cid: cidOf(rkey) })) : [],
      }),
    allocateRkey: () => {
      throw new Error("not used");
    },
    uploadPicture: () => {
      throw new Error("not used");
    },
    recordCid: () => Promise.resolve("cid"),
    applyWrites: (_did, batch) => {
      events.push(`${name}:${batch.every((write) => write.op === "delete") ? "remove" : "publish"}`);
      writes.push([...batch]);
      if (controls.failWrites) return Promise.resolve({ ok: false, failure: "pds_unreachable" });
      // A space refuses the whole batch when one write names a record that is gone, or creates one that is there.
      const there = (write: DocumentWrite) =>
        write.collection === PAGE ? currentPage !== null : cards.has(write.rkey);
      if (batch.some((write) => there(write) === (write.op === "create")))
        return Promise.resolve({ ok: false, failure: "conflict" });
      for (const write of batch) {
        if (write.collection === PAGE) currentPage = write.op === "delete" ? null : write.record;
        else if (write.op === "delete") cards.delete(write.rkey);
        else {
          cards.set(write.rkey, write.record);
          versions.set(write.rkey, (versions.get(write.rkey) ?? 0) + 1);
        }
      }
      if (controls.loseAnswers) return Promise.resolve({ ok: false, failure: "unconfirmed" });
      return Promise.resolve({ ok: true, records: batch.map(({ rkey }) => ({ rkey, cid: cidOf(rkey) })) });
    },
  };
  return { repo, writes, controls, cards, keys: () => [...cards.keys()].sort(), page: () => currentPage };
}
