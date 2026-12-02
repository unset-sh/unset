// The private-space CardRepo over a fake PDS that answers com.atproto.space.* as @atproto/pds 0.6.0 does (checked
// against the local PDS on 2026-12-02): the space is made on the first write, a stale rev is a conflict, and a card
// that is not there is not_found.
import { describe, expect, test } from "bun:test";
import type { Agent } from "@atproto/api";
import type { Did } from "../../../domains/identity/index.ts";
import { createSpaceCardRepo } from "./space-repo.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const SPACE = `at:space/${DID}/sh.unset.space.private/3n3nuu23k2l2d`;

function pds() {
  const state = { space: null as string | null, rev: 0, records: new Map<string, unknown>(), created: 0 };
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fetchHandler = async (path: string, init: RequestInit) => {
    const url = new URL(path, "https://pds.example");
    const nsid = url.pathname.slice("/xrpc/".length);
    const body = init.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>);
    switch (nsid) {
      case "com.atproto.space.listSpaces":
        // An OAuth grant for one space type lists only that type's spaces of its own authority.
        if (url.searchParams.get("spaceType") !== "sh.unset.space.private" || url.searchParams.get("spaceDid") !== DID)
          return json({ error: "ScopeMissingError", message: "Missing required scope" }, 403);
        return json({ spaces: state.space === null ? [] : [{ space: state.space }] });
      case "com.atproto.space.createSpace":
        state.created += 1;
        state.space = SPACE;
        return json({ space: SPACE });
      case "com.atproto.space.getLatestCommit":
        return state.rev === 0
          ? json({ error: "RepoNotFound", message: "no repo" }, 400)
          : json({ commit: { rev: `rev${state.rev}` } });
      case "com.atproto.space.getRecord": {
        const key = `${url.searchParams.get("collection")}/${url.searchParams.get("rkey")}`;
        const value = state.records.get(key);
        return value === undefined
          ? json({ error: "RecordNotFound", message: "no record" }, 400)
          : json({ value, cid: "bafyreicid" });
      }
      case "com.atproto.space.applyWrites": {
        state.rev += 1;
        const writes = body.writes as { $type: string; collection: string; rkey: string; value?: unknown }[];
        return json({
          results: writes.map((write) => {
            const key = `${write.collection}/${write.rkey}`;
            if (write.$type.endsWith("#delete")) {
              state.records.delete(key);
              return {};
            }
            state.records.set(key, write.value);
            return { uri: `${SPACE}/${DID}/${key}`, cid: "bafyreicid" };
          }),
        });
      }
      default:
        return json({ error: "MethodNotImplemented" }, 501);
    }
  };
  const agent = { fetchHandler } as unknown as Agent;
  const pdsCall = (async (_ctx: unknown, _did: unknown, op: (agent: Agent) => Promise<unknown>) => ({
    kind: "ok",
    value: await op(agent),
  })) as never;
  return { state, repo: createSpaceCardRepo(pdsCall) };
}

const card = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Members only." } };

describe("a member's private space", () => {
  test("the first write makes the space, and the card reads back from it", async () => {
    const { state, repo } = pds();
    expect(await repo.latestCommit(DID)).toEqual({ ok: true, cid: "none" });
    expect(await repo.loadCard(DID, "3jzfcijpj2z2a")).toEqual({ ok: false, failure: "not_found" });
    const saved = await repo.applyWrites(
      DID,
      [{ op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: card }],
      "none",
    );
    expect(saved).toEqual({ ok: true, records: [{ rkey: "3jzfcijpj2z2a", cid: "bafyreicid" }] });
    expect(state.created).toBe(1);
    expect(await repo.loadCard(DID, "3jzfcijpj2z2a")).toEqual({ ok: true, value: card, cid: "bafyreicid" });
  });

  test("a write built on an older rev is a conflict and writes nothing", async () => {
    const { state, repo } = pds();
    await repo.applyWrites(
      DID,
      [{ op: "create", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a", record: card }],
      "none",
    );
    expect(
      await repo.applyWrites(DID, [{ op: "delete", collection: "sh.unset.card", rkey: "3jzfcijpj2z2a" }], "none"),
    ).toEqual({
      ok: false,
      failure: "conflict",
    });
    expect(state.records.size).toBe(1);
    expect(state.created).toBe(1);
  });
});
