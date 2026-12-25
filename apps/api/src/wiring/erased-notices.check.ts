// Friendships and the deletion of everything unset saved, with the grant a sign-in gives, on a real PDS. Where another app
// left something of the member's in the same inbox, each of ours goes by its key (libs/atproto/pds/space-repo.ts).
//   bun run with:pds bun test ./apps/api/src/wiring/erased-notices.check.ts
import { expect, test } from "bun:test";
import { agentOf, newAccount } from "../libs/atproto/accounts.check.ts";
import { SCOPE } from "../libs/atproto/oauth/scopes.ts";
import { createPrivateRecords, createForeignSpaceWrites, newRecordKey } from "../libs/atproto/pds/space-repo.ts";
import { recordsIn, signedIn } from "../libs/atproto/signed-in.check.ts";
import { createGraph } from "../modules/graph/graph.ts";
import { inboxOf, world } from "../modules/graph/test-world.ts";
import type { Did } from "../shared/identity/index.ts";

type Graph = ReturnType<typeof createGraph>;
const THEIRS = "com.example.note";
const NOTICE = "sh.unset.graph.notice";
const FRIEND_REQUEST = "sh.unset.graph.friendRequest";

test.each([
  ["was accepted", (graph: Graph, me: Did, other: Did) => graph.answer(me, other, true)],
  ["was declined", (graph: Graph, me: Did, other: Did) => graph.answer(me, other, false)],
  [
    "ended",
    async (graph: Graph, me: Did, other: Did) => {
      expect(await graph.answer(me, other, true)).toMatchObject({ ok: true });
      return graph.end(me, other, "friend");
    },
  ],
] as const)(
  "a notice that a friendship %s goes from an inbox that keeps another app's record",
  async (_what, act) => {
    const m = await signedIn(SCOPE);
    const { did: other } = await newAccount();
    // The member's own records and what they leave in the inbox are on their server; the other person's are in memory.
    const w = world();
    w.localMembers.add(m.did).add(other);
    const graph = createGraph({
      ...w.ports,
      newKey: newRecordKey,
      foreign: createForeignSpaceWrites(m.pdsCall),
      own: createPrivateRecords(m.pdsCall),
    });
    const inbox = inboxOf(other);
    w.spaces.set(`${inboxOf(m.did)} ${other} ${FRIEND_REQUEST} self`, {
      $type: FRIEND_REQUEST,
      subject: m.did,
      createdAt: "2026-12-22T12:00:00.000Z",
      requestId: "3jzfcijpj2z2a",
    });
    expect(await act(graph, m.did, other)).toMatchObject({ ok: true });
    expect((await recordsIn(m.did, inbox)).filter((at) => at.startsWith(NOTICE))).not.toEqual([]);
    // With the whole account, as another app may have it.
    const body = {
      space: inbox,
      repo: m.did,
      collection: THEIRS,
      rkey: "a",
      record: { $type: THEIRS },
      validate: false,
    };
    const kept = await agentOf(m.did).fetchHandler("/xrpc/com.atproto.space.putRecord", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(kept.status).toBe(200);
    expect(await m.cleanUp()).toEqual({ left: 1 });
    expect(await recordsIn(m.did, inbox)).toEqual([`${THEIRS}/a`]);
  },
  60_000,
);
