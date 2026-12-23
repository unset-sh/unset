import { isActionFailure } from "@sveltejs/kit";
import { expect, test, vi } from "vitest";
import type { DocumentSave } from "#lib/server/accounts/index.ts";
import type { Accounts } from "#lib/server/backend/accounts.ts";
import { messageOf } from "#lib/errors/index.ts";

let answer: Awaited<ReturnType<Accounts["saveDocuments"]>>;
const received: unknown[] = [];
const first: unknown[] = [];
vi.mock("#lib/server/compose.ts", () => ({
  services: () => ({
    accounts: {
      saveDocuments: async (_token: string, documents: unknown, _deadline: unknown, firstPage: unknown) => {
        received.push(documents);
        first.push(firstPage);
        return answer;
      },
    },
  }),
}));
vi.mock("#lib/server/runtime.ts", () => ({ config: { UNSET_ENV: "test" } }));
const { actions } = await import("./+page.server.ts");

function event(form: Record<string, string> = {}): Parameters<typeof actions.save>[0] {
  return {
    request: new Request("http://web/me/@ada.example?/save", { method: "POST", body: new URLSearchParams(form) }),
    locals: {
      reqId: "synthetic",
      steps: [],
      deadline: AbortSignal.timeout(5000),
      clientIp: null,
      member: {
        did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
        token: "synthetic-session",
        email: "confirmed",
        legal: null,
      },
    },
    params: { actor: "ada.example" },
    route: { id: "/(app)/me/@[actor=actor]" },
    url: new URL("http://web/me/@ada.example?/save"),
    platform: undefined,
    isDataRequest: false,
    isSubRequest: false,
    isRemoteRequest: false,
    get cookies(): never {
      throw new Error("cookies unused");
    },
    get tracing(): never {
      throw new Error("tracing unused");
    },
    get fetch(): never {
      throw new Error("fetch unused");
    },
    getClientAddress: () => "127.0.0.1",
    setHeaders: () => undefined,
  };
}
const saved: DocumentSave = {
  saved: [{ rkey: "3created", cid: "cid-created", index: 0 }],
  deleted: [],
  conflicts: [],
  refused: [],
  unsaved: [],
  stopped: "pds_unreachable",
};

test("partial publication keeps canonical saved identities and reports an incomplete save", async () => {
  answer = { ok: true, save: saved };
  expect(await actions.save(event())).toEqual({ error: messageOf("profile.pds_unavailable"), save: saved });
});

test("an empty retry reaches publication without recreating any card and clears the error on success", async () => {
  const complete: DocumentSave = { saved: [], deleted: [], conflicts: [], refused: [], unsaved: [] };
  answer = { ok: true, save: complete };
  received.length = 0;
  expect(await actions.save(event())).toEqual({ error: null, save: complete });
  expect(received).toEqual([[]]);
});

test("a failed retry remains an action failure rather than a saved confirmation", async () => {
  answer = { ok: false, code: "profile.pds_unavailable" };
  const result = await actions.save(event());
  expect(isActionFailure(result) && result.data).toEqual({ error: messageOf("profile.pds_unavailable"), save: null });
});

test("a save says that it makes the member's first page only when the editor was told they have none", async () => {
  answer = { ok: true, save: saved };
  first.length = 0;
  await actions.save(event({ firstPage: "1" }));
  await actions.save(event());
  expect(first).toEqual([true, false]);
});

test("a form from before new cards had keys is refused, and says to reload, before anything is sent", async () => {
  answer = { ok: true, save: saved };
  received.length = 0;
  const old = { op: "edit", rkey: "", cid: "", text: "My words", layout: "", surface: "", content: "" };
  const result = await actions.save(event(old));
  expect(isActionFailure(result) && [result.status, result.data]).toEqual([
    409,
    {
      error:
        "This page was opened before unset was updated, so nothing was saved. Copy what you want to keep, then reload the page.",
      save: null,
    },
  ]);
  expect(received).toEqual([]);
});
