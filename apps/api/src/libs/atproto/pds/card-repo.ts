// The member's cards, over their OAuth session. A save is one applyWrites of the records that changed, swapped on the
// repo commit.
import { TID } from "@atproto/common-web";
import { recordCid } from "@unset-sh/lexicons";
import { createWebpUpload } from "./blob-upload.ts";
import {
  type CardLoad,
  type CardRepo,
  type ListedRecord,
  type ReadUntil,
} from "../../../shared/documents/card-repo.ts";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../shared/documents/visibility.ts";
import type { PdsContext } from "./pds-call.ts";
import { failureOf } from "./record-store.ts";
import { applyRecordWrites, latestCommit, loadRecord, type PdsCall } from "./repo-record.ts";
import { publicRecords } from "./space-client.ts";
import { forReads } from "./view-reads.ts";

function context(until?: ReadUntil): PdsContext {
  return {
    memo: new Map(),
    deadline: until?.deadline ?? AbortSignal.timeout(15_000),
    deadlineAt: until?.deadlineAt ?? performance.now() + 15_000,
  };
}

export function createCardRepo(pdsCall: PdsCall): CardRepo {
  const readCall = forReads(pdsCall);
  return {
    async latestCommit(did) {
      const result = await latestCommit(readCall, context(), did);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, ...result.value };
    },
    async loadPage(did, until) {
      const result = await loadRecord(readCall, context(until), did, {
        collection: PAGE_COLLECTION,
        rkey: MAIN_PAGE,
      });
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value?.value ?? null, cid: result.value?.cid ?? null };
    },
    async loadCard(did, rkey): Promise<CardLoad> {
      const result = await loadRecord(readCall, context(), did, { collection: CARD_COLLECTION, rkey });
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value === null) return { ok: false, failure: "not_found" };
      return { ok: true, value: result.value.value, cid: result.value.cid };
    },
    async listRecords(did, collection, until, clearEnd) {
      const result = await readCall(
        context(until),
        did,
        async (_agent, client) => {
          const records: ListedRecord[] = [];
          for await (const page of publicRecords(client, collection, undefined, clearEnd)) records.push(...page);
          return records;
        },
        { idempotent: true },
      );
      return result.kind === "ok" ? { ok: true, records: result.value } : { ok: false, failure: failureOf(result) };
    },
    // The lexicon's card key is a TID. TID.nextStr is monotonic within a process, so two cards in one save never share
    // one (the TID generator keeps the last timestamp and a counter as module state).
    allocateRkey: () => TID.nextStr(),
    uploadPicture: createWebpUpload(pdsCall),
    // The PDS computes the same CID when it stores the record (@unset-sh/lexicons `recordCid`). The save checks the CID
    // the commit answers against this one.
    recordCid,
    async applyWrites(did, writes, swapCommit) {
      const result = await applyRecordWrites(pdsCall, context(), did, writes, swapCommit);
      if (result.kind === "transient" && result.wroteNothing === undefined)
        return { ok: false, failure: "unconfirmed" };
      if (result.kind === "transient" && result.wroteNothing === "refused") return { ok: false, failure: "failed" };
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value.kind !== "saved") return { ok: false, failure: result.value.kind };
      return { ok: true, records: result.value.records };
    },
  };
}
