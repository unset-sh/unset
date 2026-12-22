// The member's cards, over their OAuth session. A save is one applyWrites of the records that changed, swapped on the
// repo commit.
import { lexToJson } from "@atproto/api";
import { TID } from "@atproto/common-web";
import { recordCid } from "@unset-sh/lexicons";
import { createWebpUpload } from "./blob-upload.ts";
import { type CardLoad, type CardRepo, type ListedRecord, MAX_LISTED } from "../../../domains/page/card-repo.ts";
import { CARD_COLLECTION } from "../../../domains/page/public-page.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "../../../domains/page/visibility.ts";
import type { StoreFailure } from "../../../domains/profile/store.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";
import { applyRecordWrites, latestCommit, loadRecord, type PdsCall } from "./repo-record.ts";

function context(): PdsContext {
  return { memo: new Map(), deadline: AbortSignal.timeout(15_000), deadlineAt: performance.now() + 15_000 };
}

function failureOf(result: Exclude<PdsResult<unknown>, { kind: "ok" }>): StoreFailure {
  switch (result.kind) {
    case "transient":
      return "pds_unreachable";
    case "auth_dead":
      return "session_ended";
    case "scope_missing":
      return "scope_missing";
    case "rejected":
      return "failed";
  }
}

export function createCardRepo(pdsCall: PdsCall): CardRepo {
  return {
    async latestCommit(did) {
      const result = await latestCommit(pdsCall, context(), did);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, ...result.value };
    },
    async loadPage(did) {
      const result = await loadRecord(pdsCall, context(), did, {
        collection: PAGE_COLLECTION,
        rkey: MAIN_PAGE,
      });
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value === null ? null : result.value.value };
    },
    async loadCard(did, rkey): Promise<CardLoad> {
      const result = await loadRecord(pdsCall, context(), did, { collection: CARD_COLLECTION, rkey });
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value === null) return { ok: false, failure: "not_found" };
      return { ok: true, value: result.value.value, cid: result.value.cid };
    },
    async listRecords(did, collection) {
      const result = await pdsCall(
        context(),
        did,
        async (agent) => {
          const records: ListedRecord[] = [];
          let cursor: string | undefined;
          do {
            const { data } = await agent.com.atproto.repo.listRecords({
              repo: did,
              collection,
              limit: 100,
              ...(cursor === undefined ? {} : { cursor }),
            });
            for (const record of data.records) {
              const rkey = record.uri.split("/").pop() ?? "";
              records.push({ rkey, cid: record.cid, value: lexToJson(record.value) });
            }
            cursor = data.records.length === 0 ? undefined : data.cursor;
          } while (cursor !== undefined && records.length < MAX_LISTED);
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
      // A timeout or a server error may come after the commit landed. A 429 or the session lock timing out does not.
      if (result.kind === "transient" && result.code === "pds_unavailable")
        return { ok: false, failure: "unconfirmed" };
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value.kind !== "saved") return { ok: false, failure: result.value.kind };
      return { ok: true, records: result.value.records };
    },
  };
}
