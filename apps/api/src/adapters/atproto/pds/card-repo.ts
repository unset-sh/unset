// The member's cards, over their OAuth session. A save is one applyWrites of the records that changed.
import { nextCardRkey } from "@unset-sh/lexicons";
import { MAIN_PAGE_ADDRESS } from "./page-store.ts";
import type { CardLoad, CardRepo } from "../../../domains/profile/card-repo.ts";
import { CARD_COLLECTION } from "../../../domains/profile/public-page.ts";
import type { StoreFailure } from "../../../domains/profile/store.ts";
import type { PdsContext, PdsResult } from "./pds-call.ts";
import { applyRecordWrites, loadRecord, type PdsCall } from "./repo-record.ts";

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
    async loadPage(did) {
      const result = await loadRecord(pdsCall, context(), did, MAIN_PAGE_ADDRESS);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      return { ok: true, value: result.value === null ? null : result.value.value };
    },
    async loadCard(did, rkey): Promise<CardLoad> {
      const result = await loadRecord(pdsCall, context(), did, { collection: CARD_COLLECTION, rkey });
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value === null) return { ok: false, failure: "not_found" };
      return { ok: true, value: result.value.value, cid: result.value.cid };
    },
    allocateRkey() {
      return nextCardRkey();
    },
    async applyWrites(did, writes) {
      const result = await applyRecordWrites(pdsCall, context(), did, writes);
      if (result.kind !== "ok") return { ok: false, failure: failureOf(result) };
      if (result.value.kind === "conflict") return { ok: false, failure: "conflict" };
      return { ok: true, records: result.value.records };
    },
  };
}
