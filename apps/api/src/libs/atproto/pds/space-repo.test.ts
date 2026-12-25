// The private-space CardRepo over a fake PDS that answers com.atproto.space.* as the PDS does: the space is made on the
// first write, a stale rev is a conflict, and a card that is not there is not_found.
import { spaceAnswer } from "../test-space-rules.ts";
import { describe, expect, test } from "bun:test";
import type { Agent } from "@atproto/api";
import { recordCid } from "@unset-sh/lexicons";
import type { Did } from "../../../shared/identity/index.ts";
import { KEY_COPY_READ } from "../../egress/library-fetch.ts";
import { SCOPE, SPACES_SCOPE } from "../oauth/scopes.ts";
import {
  createChatKeyCopies,
  createMemberLists,
  createPrivateImages,
  createPrivatePages,
  createPrivateRecord,
  createPrivateRecords,
  createMemberRecordsCleanup,
  createSpaceCardRepo,
  spaceWrite,
  UNSET_RECORD_COLLECTIONS,
} from "./space-repo.ts";
import type { CardRepo } from "../../../shared/documents/card-repo.ts";
import { SpaceRulesError } from "./pds-errors.ts";
import { type DocumentWrite, documentCommit } from "../../../shared/documents/page-commit.ts";
import { UnclearEndError } from "../listing.ts";
import { applyWrites, context } from "./space-client.ts";
import { createPdsCall, type PdsResult } from "./pds-call.ts";
import { memberClient } from "./repo-client.ts";
import type { PdsCall, PdsOperation } from "./repo-record.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const SPACE = `at:space/${DID}/sh.unset.space.private/3n3nuu23k2l2d`;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";

/** The revision of a space after `count` batches. */
const revision = (count: number) => `3n3nuu23k2l${"234567ab"[count >> 3]}${"234567ab"[count % 8]}`;

function pds() {
  const state = {
    space: null as string | null,
    rev: 0,
    records: new Map<string, unknown>(),
    created: 0,
    /** How often the member's spaces were asked for. */
    looked: 0,
    /** Awaited before a batch arrives. */
    arrives: undefined as (() => Promise<void>) | undefined,
    /** Whether the sign-in is older than the fence. */
    beforeFence: false,
    /** Whether the answer to a batch that landed gets back; a status is what comes in its place. */
    answers: true as true | number,
    /** Whether that answer names no version: `results` is optional (com.atproto.space.applyWrites). */
    unnamed: false,
    /** The status a batch is refused with before it is written. */
    refuses: undefined as number | undefined,
    /** What it says in place of its usual answer to a method, for each page asked of it. */
    says: new Map<string, (cursor: string | null) => unknown>(),
    puts: 0,
    /** Whether another app let everyone read the space. */
    open: false,
  };
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const fetchHandler = async (path: string, init: RequestInit) => {
    const url = new URL(path, "https://pds.example");
    const nsid = url.pathname.slice("/xrpc/".length);
    const body = init.body === undefined ? {} : (JSON.parse(init.body as string) as Record<string, unknown>);
    const said = state.says.get(nsid.slice("com.atproto.space.".length));
    if (said !== undefined) return json(said(url.searchParams.get("cursor")));
    switch (nsid) {
      case "com.atproto.space.putRecord":
        state.puts += 1;
        return json({ uri: `${SPACE}/x`, cid: CID });
      case "com.atproto.space.listSpaces":
        state.looked += 1;
        // An OAuth grant for one space type lists only that type's spaces of its own authority.
        if (url.searchParams.get("spaceType") !== "sh.unset.space.private" || url.searchParams.get("spaceDid") !== DID)
          return json({ error: "ScopeMissingError", message: "Missing required scope" }, 403);
        return json({ spaces: state.space === null ? [] : [{ space: state.space }] });
      case "com.atproto.space.getSpace":
        return state.open
          ? json({ space: SPACE, policy: { $type: "com.atproto.memberspace.policy", publicRead: true } })
          : spaceAnswer(url.searchParams.get("space"));
      case "com.atproto.space.createSpace":
        state.created += 1;
        state.space = SPACE;
        return json({ space: SPACE });
      case "com.atproto.space.getLatestCommit":
        return state.rev === 0
          ? json({ error: "RepoNotFound", message: "no repo" }, 400)
          : json({ commit: { rev: revision(state.rev) } });
      case "com.atproto.space.getRecord": {
        const key = `${url.searchParams.get("collection")}/${url.searchParams.get("rkey")}`;
        const value = state.records.get(key);
        return value === undefined
          ? json({ error: "RecordNotFound", message: "no record" }, 400)
          : json({ value, cid: await recordCid(value) });
      }
      case "com.atproto.space.listRecords": {
        const collection = `${url.searchParams.get("collection")}/`;
        const keys = [...state.records.keys()].filter((key) => key.startsWith(collection));
        return json({ records: keys.map((key) => ({ rkey: key.slice(collection.length), cid: CID })) });
      }
      case "com.atproto.space.applyWrites": {
        await state.arrives?.();
        if (state.refuses !== undefined) return json({ error: "Refused" }, state.refuses);
        // All or nothing, by what is there on arrival (@atproto/pds 0.6.0, actor-store/space).
        const writes = body.writes as { $type: string; collection: string; rkey: string; value?: unknown }[];
        if (state.beforeFence && writes.some((write) => write.collection === "sh.unset.fence"))
          return json({ error: "ScopeMissingError", message: "Missing required scope" }, 403);
        const cids = await Promise.all(
          writes.map((write) => (write.value === undefined ? "" : recordCid(write.value))),
        );
        const next = new Map(state.records);
        const results: { uri?: string; cid?: string }[] = [];
        for (const [at, write] of writes.entries()) {
          const [key, creates] = [`${write.collection}/${write.rkey}`, write.$type.endsWith("#create")];
          if (next.has(key) === creates)
            return json({ error: creates ? "RecordAlreadyExists" : "RecordNotFound", message: key }, 400);
          if (write.$type.endsWith("#delete")) {
            next.delete(key);
            results.push({});
            continue;
          }
          next.set(key, write.value);
          results.push({ uri: `${SPACE}/${DID}/${key}`, cid: cids[at] ?? "" });
        }
        state.records = next;
        state.rev += 1;
        if (state.answers === true) return json(state.unnamed ? {} : { results });
        return json({ error: "Unanswered" }, state.answers);
      }
      default:
        return json({ error: "MethodNotImplemented" }, 501);
    }
  };
  const agent = { fetchHandler } as unknown as Agent;
  const pdsCall = (async (_ctx, _did, op) => {
    try {
      return { kind: "ok", value: await op(agent, memberClient(agent, DID)) };
    } catch (error) {
      if (error instanceof SpaceRulesError) return { kind: "rejected", xrpcError: error.name, status: 403 };
      const { status, error: xrpcError } = error as { status: number; error: string };
      if (xrpcError === "ScopeMissingError") return { kind: "scope_missing" };
      if (status === 429) return { kind: "transient", code: "pds_rate_limited" };
      return status === 400 ? { kind: "rejected", xrpcError, status } : { kind: "transient", code: "pds_unavailable" };
    }
  }) as PdsCall;
  /** What an image from before the fence sends: its own writes and nothing else. */
  const older = (writes: Parameters<CardRepo["applyWrites"]>[1]) =>
    pdsCall(context(), DID, (_agent, client) => applyWrites(client, SPACE, writes.map(spaceWrite)), {
      idempotent: false,
    });
  const repo = createSpaceCardRepo(pdsCall);
  return {
    state,
    repo,
    /** The same repo, which keeps the space's address in `turn`. */
    inTurn: (turn: Map<string, string>) => createSpaceCardRepo(pdsCall, undefined, () => turn),
    older,
    pdsCall,
    preferences: createPrivateRecord(pdsCall, "sh.unset.preferences", "self"),
  };
}

const card = { $type: "sh.unset.card", content: { $type: "sh.unset.md.defs#document", text: "Members only." } };

const [CARD, KEY] = ["sh.unset.card", "3jzfcijpj2z2a"] as const;
const withText = (text: string) => ({ ...card, content: { ...card.content, text } });
const headOf = async (repo: CardRepo): Promise<string> => {
  const head = await repo.latestCommit(DID);
  if (!head.ok) throw new Error(head.failure);
  return head.cid;
};
const create = (repo: CardRepo, head: string, rkey: string = KEY) =>
  repo.applyWrites(DID, [{ op: "create", collection: CARD, rkey, record: card }], head);
const update = (repo: CardRepo, head: string, text: string) =>
  repo.applyWrites(DID, [{ op: "update", collection: CARD, rkey: KEY, record: withText(text) }], head);
const remove = (repo: CardRepo, head: string) =>
  repo.applyWrites(DID, [{ op: "delete", collection: CARD, rkey: KEY }], head);

describe("a member's private space", () => {
  test("the first write makes the space, and the card reads back from it", async () => {
    const { state, repo } = pds();
    expect(await repo.latestCommit(DID)).toMatchObject({ ok: true });
    expect(await repo.loadCard(DID, "3jzfcijpj2z2a")).toEqual({ ok: false, failure: "not_found" });
    const cid = await recordCid(card);
    expect(await create(repo, await headOf(repo))).toEqual({ ok: true, records: [{ rkey: KEY, cid }] });
    expect(state.created).toBe(1);
    expect(await repo.loadCard(DID, KEY)).toMatchObject({ ok: true, value: card });
  });

  test("a write built on an older rev is a conflict and writes nothing", async () => {
    const { state, repo } = pds();
    const before = await headOf(repo);
    await create(repo, before);
    expect(await remove(repo, before)).toEqual({ ok: false, failure: "conflict" });
    expect(await repo.loadCard(DID, KEY)).toMatchObject({ ok: true });
    expect(state.created).toBe(1);
  });

  test("is asked for until it is there, and then once in a turn, by whatever the turn does", async () => {
    const { state, inTurn } = pds();
    const repo = inTurn(new Map());
    await repo.loadPage(DID);
    await create(repo, await headOf(repo));
    // The page and the head found none, and the first write looks once more before it makes one.
    expect([state.looked, state.created]).toEqual([3, 1]);
    await update(repo, await headOf(repo), "second");
    expect(await repo.loadCard(DID, KEY)).toMatchObject({ ok: true, value: withText("second") });
    expect(await repo.listRecords(DID, CARD)).toMatchObject({ ok: true });
    expect(state.looked).toBe(3);
    await inTurn(new Map()).loadCard(DID, KEY);
    expect(state.looked).toBe(4);
  });

  test("is asked for each time outside a turn, and another member's is never taken for it", async () => {
    const { state, repo, inTurn } = pds();
    await create(repo, await headOf(repo));
    const before = state.looked;
    await repo.loadCard(DID, KEY);
    await repo.loadCard(DID, KEY);
    expect(state.looked).toBe(before + 2);
    const turn = new Map<string, string>();
    await inTurn(turn).loadCard(DID, KEY);
    expect([...turn]).toEqual([[`sh.unset.space.private ${DID}`, SPACE]]);
    await inTurn(turn).loadCard("did:plc:cccccccccccccccccccccccc" as Did, KEY);
    expect(state.looked).toBe(before + 4);
  });
});

describe("a member's private page", () => {
  const [OTHER, PAGE] = ["3jzfcijpj2z2b", "sh.unset.actor.page/self"];
  const pageOf = (...cards: (readonly [rkey: string, visibility: string])[]) => ({
    $type: "sh.unset.actor.page",
    cards: cards.map(([rkey, visibility]) => ({ uri: `at://${DID}/${CARD}/${rkey}`, visibility })),
  });
  /** Reads the page with what each try of the call finds; a record that is an error cannot be read then. */
  const read = async (...tries: Record<string, unknown>[]) => {
    const { state, pdsCall } = pds();
    state.space = SPACE;
    const again = (async (...asked: Parameters<PdsCall>) => {
      let last: PdsResult<unknown> | undefined;
      for (const records of tries) {
        state.records = new (class extends Map<string, unknown> {
          override get(key: string) {
            const value = super.get(key);
            if (value instanceof Error) throw value;
            return value;
          }
        })(Object.entries(records));
        last = await pdsCall(...asked);
      }
      return last;
    }) as PdsCall;
    const result = await createPrivatePages(again).read(DID, ({ visibility }) => visibility !== "only-me");
    return { ok: result.ok, listed: result.listed?.map(({ rkey, visibility }) => [rkey, visibility]) ?? null };
  };
  const away = new Error("connection closed");
  const both = pageOf([KEY, "only-me"], [OTHER, "friends"]);

  test("names every card it lists, also those not asked for, and when one of them cannot be read", async () => {
    const listed = [
      [KEY, "only-me"],
      [OTHER, "friends"],
    ];
    expect(await read({ [PAGE]: both, [`${CARD}/${OTHER}`]: card })).toEqual({ ok: true, listed });
    expect(await read({ [PAGE]: both, [`${CARD}/${OTHER}`]: away })).toEqual({ ok: false, listed });
  });

  test("names what its last read said when the call is made again, and nothing when it was never read", async () => {
    const first = { [PAGE]: both, [`${CARD}/${OTHER}`]: away };
    expect(await read(first, { [PAGE]: away })).toMatchObject({
      ok: false,
      listed: [[KEY, "only-me"], expect.anything()],
    });
    expect(await read(first, { [PAGE]: pageOf([OTHER, "chosen"]), [`${CARD}/${OTHER}`]: away })).toEqual({
      ok: false,
      listed: [[OTHER, "chosen"]],
    });
    expect(await read(first, { [PAGE]: pageOf() })).toEqual({ ok: true, listed: [] });
    expect(await read({ [PAGE]: away })).toEqual({ ok: false, listed: null });
  });
});

describe("an answer that leaves out what a save is checked by", () => {
  const value = { $type: "sh.unset.preferences" };
  test.each([
    ["no version", { value }],
    ["a version that is none", { value, cid: "bafyreicid" }],
    ["no record", { cid: CID }],
  ])("a record with %s is an error, never one that is absent", async (_what, answer) => {
    const { state, repo, preferences } = pds();
    await create(repo, await headOf(repo));
    state.says.set("getRecord", () => answer);
    expect(await repo.loadCard(DID, KEY)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect((await repo.loadPage(DID)).ok).toBe(false);
    expect((await preferences.load(DID)).ok).toBe(false);
    expect((await preferences.saveOver(DID, value, null)).ok).toBe(false);
    expect(state.puts).toBe(0);
  });

  test("a record the PDS says is not there is still absent, and saved", async () => {
    const { state, repo, preferences } = pds();
    await create(repo, await headOf(repo));
    expect(await preferences.saveOver(DID, value, null)).toEqual({ ok: true });
    expect(state.puts).toBe(1);
  });

  test.each([
    ["nothing", {}],
    ["no revision", { commit: {} }],
    ["a revision that is none", { commit: { rev: "none" } }],
  ])("a latest commit of %s is an error, and nothing is written over it", async (_what, answer) => {
    const { state, repo } = pds();
    const first = await headOf(repo);
    await create(repo, first);
    const batches = state.rev;
    state.says.set("getLatestCommit", () => answer);
    expect(await repo.latestCommit(DID)).toEqual({ ok: false, failure: "pds_unreachable" });
    expect(await create(repo, first, "3jzfcijpj2z2b")).toMatchObject({ ok: false });
    expect(state.rev).toBe(batches);
  });

  test.each([
    ["no list", {}],
    ["an entry that is nothing", { records: [null] }],
    ["an entry without a key", { records: [{ cid: CID }] }],
    ["an entry without a version", { records: [{ rkey: "first" }] }],
    ["a cursor that is a number", { records: [{ rkey: "first", cid: CID }], cursor: 1 }],
  ])("a fence listed with %s is an error, never a space without one", async (_what, answer) => {
    const { state, repo } = pds();
    await create(repo, await headOf(repo));
    state.says.set("listRecords", () => answer);
    expect(await repo.latestCommit(DID)).toEqual({ ok: false, failure: "pds_unreachable" });
  });

  test("a fence listed over two pages is read to its end", async () => {
    const { state, repo } = pds();
    await create(repo, await headOf(repo));
    const newest = "3n3nuu23k2l2z";
    state.says.set("listRecords", (cursor) =>
      cursor === null
        ? { records: [{ rkey: "first", cid: CID }], cursor: "first" }
        : { records: [{ rkey: newest, cid: CID }] },
    );
    expect(await headOf(repo)).toContain(newest);
  });
});

describe("a batch to the private space that arrives after another one", () => {
  /** `batch` sent now, and arriving once `meanwhile` is over. */
  const late = async (w: ReturnType<typeof pds>, batch: () => Promise<unknown>, meanwhile: () => Promise<unknown>) => {
    const [sent, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    w.state.arrives = async () => {
      w.state.arrives = undefined;
      sent.resolve();
      await go.promise;
    };
    const answer = batch();
    await sent.promise;
    await meanwhile();
    go.resolve();
    return answer;
  };

  test("is a conflict, and the card written meanwhile stays", async () => {
    const w = pds();
    await create(w.repo, await headOf(w.repo));
    const head = await headOf(w.repo);
    const answer = await late(
      w,
      () => remove(w.repo, head),
      async () => expect(await update(w.repo, await headOf(w.repo), "newer")).toMatchObject({ ok: true }),
    );
    expect(answer).toEqual({ ok: false, failure: "conflict" });
    expect(await w.repo.loadCard(DID, KEY)).toMatchObject({ value: { content: { text: "newer" } } });
  });

  test("is a conflict too when it was the space's very first, however many came after", async () => {
    const w = pds();
    const head = await headOf(w.repo);
    const other = "3jzfcijpj2z2b";
    const answer = await late(
      w,
      () => create(w.repo, head, other),
      async () => {
        await create(w.repo, await headOf(w.repo));
        for (const text of ["one", "two"]) await update(w.repo, await headOf(w.repo), text);
      },
    );
    expect(answer).toEqual({ ok: false, failure: "conflict" });
    expect(await w.repo.loadCard(DID, other)).toEqual({ ok: false, failure: "not_found" });
  });

  test.each([
    ["an empty cursor", ""],
    ["the same cursor over and over", "again"],
  ])("is not said to be refused where the fence's list ends with %s and leaves out the newest", async (_what, end) => {
    const w = pds();
    await create(w.repo, await headOf(w.repo));
    const head = await headOf(w.repo);
    let said: boolean | undefined;
    const answer = await late(
      w,
      () => update(w.repo, head, "late"),
      async () => {
        w.state.says.set("listRecords", (cursor) => ({
          records: cursor === null ? [{ rkey: "first", cid: CID }] : [],
          cursor: end,
        }));
        said = await w.repo.refuseLate(DID).catch(() => false);
        w.state.says.clear();
      },
    );
    expect({ said, answer }).toMatchObject({ said: false, answer: { ok: true } });
  });

  test("lets one of twenty first ones through", async () => {
    const { repo } = pds();
    const head = await headOf(repo);
    const keys = Array.from({ length: 20 }, (_, at) => `3jzfcijpj2z${String(at + 2).padStart(2, "2")}`);
    const answers = await Promise.all(keys.map((key) => create(repo, head, key)));
    expect(answers.filter((each) => each.ok)).toHaveLength(1);
    expect(answers.filter((each) => !each.ok && each.failure === "conflict")).toHaveLength(19);
  });
});

test("a batch whose answer is lost is saved when it landed, and unconfirmed when nothing shows that it did", async () => {
  const { state, repo } = pds();
  state.answers = 503;
  expect(await create(repo, await headOf(repo))).toEqual({
    ok: true,
    records: [{ rkey: KEY, cid: await recordCid(card) }],
  });
  state.arrives = () => Promise.reject(Object.assign(new Error("timed out"), { status: 503 }));
  expect(await update(repo, await headOf(repo), "newer")).toEqual({ ok: false, failure: "unconfirmed" });
  expect(await repo.loadCard(DID, KEY)).toMatchObject({ value: card });
});

test("a batch answered with a 429 is saved when it landed all the same, and otherwise not", async () => {
  const { state, repo } = pds();
  state.answers = 429;
  expect(await create(repo, await headOf(repo))).toEqual({
    ok: true,
    records: [{ rkey: KEY, cid: await recordCid(card) }],
  });
  state.refuses = 429;
  expect(await update(repo, await headOf(repo), "newer")).toEqual({ ok: false, failure: "pds_unreachable" });
  expect(await repo.loadCard(DID, KEY)).toMatchObject({ value: card });
});

test("an older image, which knows no fence, and this one both write to the same space", async () => {
  const w = pds();
  await create(w.repo, await headOf(w.repo));
  await w.older([{ op: "update", collection: CARD, rkey: KEY, record: withText("older image") }]);
  expect(await w.repo.loadCard(DID, KEY)).toMatchObject({ value: { content: { text: "older image" } } });
  expect(await update(w.repo, await headOf(w.repo), "this image")).toMatchObject({ ok: true });
  await w.older([{ op: "delete", collection: CARD, rkey: KEY }]);
  expect(await w.repo.loadCard(DID, KEY)).toEqual({ ok: false, failure: "not_found" });
  expect(await create(w.repo, await headOf(w.repo))).toMatchObject({ ok: true });
});

test("a sign-in that may not write the fence saves nothing and is told so, until the member signs in again", async () => {
  const w = pds();
  await create(w.repo, await headOf(w.repo));
  w.state.beforeFence = true;
  expect(await update(w.repo, await headOf(w.repo), "newer")).toEqual({ ok: false, failure: "scope_missing" });
  expect(await w.repo.loadCard(DID, KEY)).toMatchObject({ value: card });
  w.state.beforeFence = false;
  expect(await update(w.repo, await headOf(w.repo), "newest")).toMatchObject({ ok: true });
});

test("a sign-in that may not end the fence refuses no late batch, and does not say that it did", async () => {
  const w = pds();
  await create(w.repo, await headOf(w.repo));
  w.state.beforeFence = true;
  expect(await w.repo.refuseLate(DID)).toBe(false);
  w.state.beforeFence = false;
  expect(await w.repo.refuseLate(DID)).toBe(true);
});

describe("a library image in a member's private space", () => {
  // A WebP that carries an XMP chunk naming its author: Unset never writes one, but another app with the member's
  // grant can, and a private card shows the picture to every viewer the member lets in.
  const WEBP = new TextEncoder().encode(
    "RIFF8\x00\x00\x00WEBPVP8X\n\x00\x00\x00\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00VP8L\x06\x00\x00\x00pixelsXMP \x0b\x00\x00\x00<x>Jane</x>\x00",
  );

  test("answers_the_file_without_its_metadata", async () => {
    const image = {
      $type: "sh.unset.embed.image",
      image: { $type: "blob", ref: { $link: await cidOf(WEBP) }, mimeType: "image/webp", size: WEBP.length },
      aspectRatio: { width: 1, height: 1 },
      createdAt: "2026-12-01T12:00:00.000Z",
    };
    const fetchHandler = (path: string) => {
      switch (new URL(path, "https://pds.example").pathname.slice("/xrpc/".length)) {
        case "com.atproto.space.listSpaces":
          return Promise.resolve(Response.json({ spaces: [{ space: SPACE }] }));
        case "com.atproto.space.getRecord":
          return Promise.resolve(Response.json({ value: image, cid: CID }));
        case "com.atproto.space.getBlob":
          return Promise.resolve(new Response(WEBP));
        default:
          return Promise.resolve(Response.json({ error: "MethodNotImplemented" }, { status: 501 }));
      }
    };
    const agent = { fetchHandler } as unknown as Agent;
    const pdsCall = (async (_ctx: unknown, _did: unknown, op: PdsOperation<unknown>) => ({
      kind: "ok",
      value: await op(agent, memberClient(agent, DID)),
    })) as never;

    const result = await createPrivateImages(pdsCall).read(DID, "3jzfcijpj2z2i", CID);
    expect(result).toEqual({ ok: true, bytes: expect.any(Uint8Array) as Uint8Array, pixels: { width: 1, height: 1 } });
    const served = new TextDecoder().decode(result.ok ? result.bytes : undefined);
    expect(served).toStartWith("RIFF");
    expect(served).toContain("pixels");
    expect(served).not.toContain("Jane");
  });

  describe("one that is not there is told from one that cannot be read", () => {
    type Answers = Partial<Record<"listSpaces" | "getRecord" | "getBlob", () => Response>>;
    const error = (name: string, status: number) => () => Response.json({ error: name, message: name }, { status });
    const read = async (answers: Answers, ended?: Exclude<PdsResult<never>, { kind: "ok" }>) => {
      const image = {
        $type: "sh.unset.embed.image",
        image: { $type: "blob", ref: { $link: await cidOf(WEBP) }, mimeType: "image/webp", size: WEBP.length },
        aspectRatio: { width: 1, height: 1 },
        createdAt: "2026-12-01T12:00:00.000Z",
      };
      const usual = {
        listSpaces: () => Response.json({ spaces: [{ space: SPACE }] }),
        getRecord: () => Response.json({ value: image, cid: CID }),
        getBlob: () => new Response(WEBP),
      };
      const agent = {
        fetchHandler: async (path: string) => {
          const method = new URL(path, "https://pds.example").pathname.slice("/xrpc/com.atproto.space.".length);
          return { ...usual, ...answers }[method as keyof typeof usual]();
        },
      } as unknown as Agent;
      const pdsCall = (async (_ctx: unknown, _did: unknown, op: PdsOperation<unknown>) => {
        if (ended !== undefined) return ended;
        try {
          return { kind: "ok", value: await op(agent, memberClient(agent, DID)) };
        } catch {
          return { kind: "transient", code: "pds_unavailable" };
        }
      }) as never;
      return createPrivateImages(pdsCall).read(DID, "3jzfcijpj2z2i", CID);
    };

    test.each<[string, Answers]>([
      ["no space", { listSpaces: () => Response.json({ spaces: [] }) }],
      ["no record", { getRecord: error("RecordNotFound", 400) }],
      ["another version of it", { getRecord: () => Response.json({ value: {}, cid: `${CID.slice(0, -1)}a` }) }],
      ["no file", { getBlob: error("BlobNotFound", 400) }],
    ])("%s is not found", async (_what, answers) => {
      expect(await read(answers)).toEqual({ ok: false, reason: "not_found" });
    });

    test.each<[string, Answers]>([
      ["its space", { listSpaces: error("InternalServerError", 500) }],
      ["its record", { getRecord: error("UpstreamFailure", 502) }],
      ["its file, from a PDS that is down", { getBlob: error("BlobNotFound", 503) }],
      ["its file, from a busy PDS", { getBlob: error("RateLimitExceeded", 429) }],
      ["its file, refused for another reason", { getBlob: error("InvalidToken", 401) }],
    ])("%s unread is unavailable", async (_what, answers) => {
      expect(await read(answers)).toEqual({ ok: false, reason: "unavailable" });
    });

    test("an owner whose sign-in ended or does not answer leaves it unavailable", async () => {
      expect(await read({}, { kind: "auth_dead" } as never)).toEqual({ ok: false, reason: "unavailable" });
      expect(await read({}, { kind: "transient" } as never)).toEqual({ ok: false, reason: "unavailable" });
    });
  });
});

/** A raw-codec sha256 CIDv1, as a PDS names an uploaded file. */
async function cidOf(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  const all = [0x01, 0x55, 0x12, 0x20, ...digest];
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "b";
  for (const byte of all) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits > 0 ? out + alphabet[(value << (5 - bits)) & 31] : out;
}

describe("a member's chat key copy in their private space", () => {
  /** uploadBlob, then the space's record and blob calls, as the PDS answers them. */
  function keyPds(spaces = true, scope = SCOPE, failure?: Exclude<PdsResult<never>, { kind: "ok" }>) {
    const state = {
      space: null as string | null,
      record: null as Record<string, unknown> | null,
      blobs: new Map<string, Uint8Array>(),
      tamper: false,
      uploadedAs: "",
      uploads: 0,
      refuseSpace: false,
      refuseDelete: false,
      refusePut: false,
      keyCopyReads: 0,
      requests: [] as string[],
      retryable: [] as boolean[],
    };
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    const fetchHandler = async (path: string, init: RequestInit) => {
      const url = new URL(path, "https://pds.example");
      const nsid = url.pathname.slice("/xrpc/".length);
      state.requests.push(nsid);
      if (!spaces && nsid.startsWith("com.atproto.space."))
        return json({ error: "MethodNotImplemented", message: "Method Not Implemented" }, 501);
      switch (nsid) {
        case "com.atproto.repo.uploadBlob": {
          const bytes = init.body as Uint8Array;
          const cid = await cidOf(bytes);
          state.blobs.set(cid, bytes);
          state.uploads += 1;
          state.uploadedAs = new Headers(init.headers).get("content-type") ?? "";
          return json({ blob: { $type: "blob", ref: { $link: cid }, mimeType: state.uploadedAs, size: bytes.length } });
        }
        case "com.atproto.space.listSpaces":
          return json({ spaces: state.space === null ? [] : [{ space: state.space }] });
        case "com.atproto.space.getSpace":
          return spaceAnswer(url.searchParams.get("space"));
        case "com.atproto.space.createSpace":
          if (state.refuseSpace) return json({ error: "InvalidRequest", message: "space-write-day" }, 400);
          state.space = SPACE;
          return json({ space: SPACE });
        case "com.atproto.space.putRecord":
          if (state.refusePut) return json({ error: "InvalidRequest", message: "refused" }, 400);
          state.record = (JSON.parse(init.body as string) as { record: Record<string, unknown> }).record;
          return json({ uri: `${SPACE}/x`, cid: CID });
        case "com.atproto.space.getRecord":
          return state.record === null
            ? json({ error: "RecordNotFound", message: "no record" }, 400)
            : json({ value: state.record, cid: CID });
        case "com.atproto.space.getBlob": {
          if (new Headers(init.headers).has(KEY_COPY_READ)) state.keyCopyReads += 1;
          const bytes = state.blobs.get(url.searchParams.get("cid") ?? "");
          if (bytes === undefined) return json({ error: "BlobNotFound" }, 400);
          return new Response(state.tamper ? new Uint8Array([...bytes, 0]) : bytes);
        }
        case "com.atproto.space.deleteRecord":
          if (state.refuseDelete) return json({ error: "InvalidRequest", message: "refused" }, 400);
          state.record = null;
          return json({});
        default:
          return json({ error: "MethodNotImplemented" }, 501);
      }
    };
    const agent = { fetchHandler, sessionManager: { getTokenInfo: async () => ({ scope }) } } as unknown as Agent;
    const pdsCall: PdsCall = async (_ctx, _did, op, opts) => {
      state.retryable.push(opts.idempotent);
      if (failure !== undefined) return failure;
      try {
        return { kind: "ok", value: await op(agent, memberClient(agent, DID)) };
      } catch {
        return { kind: "rejected", xrpcError: "InvalidRequest", status: 400 };
      }
    };
    return { state, copies: createChatKeyCopies(pdsCall) };
  }
  const file = new TextEncoder().encode('{"v":1,"roomKeys":"ciphertext"}');
  const NOW = new Date("2026-12-03T12:00:00.000Z");

  test("a copy is a blob the record names, read back only when its bytes match; a new one replaces it", async () => {
    const { state, copies } = keyPds();
    expect(await copies.status(DID)).toEqual({ available: true, writable: true, savedAt: null, keyCount: null });
    expect(await copies.read(DID)).toBeNull();
    expect(await copies.save(DID, file, 12, NOW)).toBe(true);
    expect(state.uploadedAs).toBe("application/json");
    expect(state.record).toMatchObject({
      $type: "sh.unset.chat.keyBackup",
      version: 1,
      keyCount: 12,
      createdAt: NOW.toISOString(),
    });
    expect(await copies.status(DID)).toEqual({
      available: true,
      writable: true,
      savedAt: NOW.toISOString(),
      keyCount: 12,
    });
    expect(await copies.read(DID)).toEqual(file);
    expect(state.keyCopyReads).toBe(1);
    state.tamper = true;
    expect(await copies.read(DID)).toBe("unavailable");
    state.tamper = false;
    const next = new TextEncoder().encode('{"v":1,"roomKeys":"newer"}');
    expect(await copies.save(DID, next, 13, new Date(NOW.getTime() + 3_600_000))).toBe(true);
    expect(await copies.read(DID)).toEqual(next);
    expect(await copies.remove(DID)).toBe(true);
    expect(state.record).toBeNull();
    expect(await copies.read(DID)).toBeNull();
  });

  test("a copy whose record the data model cannot read reads as no copy", async () => {
    const { state, copies } = keyPds();
    expect(await copies.save(DID, file, 1, NOW)).toBe(true);
    state.record = { ...state.record, ...(JSON.parse('{"__proto__": {}}') as object) };
    expect(await copies.status(DID)).toEqual({ available: true, writable: true, savedAt: null, keyCount: null });
    expect(await copies.read(DID)).toBeNull();
  });

  test("a PDS without spaces keeps no copy: not available, and nothing to delete", async () => {
    const { copies } = keyPds(false);
    expect(await copies.status(DID)).toEqual({ available: false, writable: false, savedAt: null, keyCount: null });
    expect(await copies.save(DID, file, 1, NOW)).toBe(false);
    expect(await copies.remove(DID)).toBe(true);
  });

  test("a grant without the JSON blob scope reaches the space but may not write a copy", async () => {
    const { copies } = keyPds(true, `atproto ${SPACES_SCOPE}`);
    expect(await copies.status(DID)).toEqual({ available: true, writable: false, savedAt: null, keyCount: null });
  });

  test("a space the PDS will not make stops the save before any file is uploaded", async () => {
    const { state, copies } = keyPds();
    state.refuseSpace = true;
    expect(await copies.save(DID, file, 1, NOW)).toBe(false);
    expect(state.uploads).toBe(0);
  });

  test("a delete the PDS refuses is not reported as gone", async () => {
    const { state, copies } = keyPds();
    expect(await copies.save(DID, file, 1, NOW)).toBe(true);
    state.refuseDelete = true;
    expect(await copies.remove(DID)).toBe(false);
    expect(state.record).not.toBeNull();
  });

  test.each(["transient", "auth_dead", "scope_missing"] as const)(
    "%s keeps a copy unreadable and never reports it saved or deleted",
    async (kind) => {
      const failure = kind === "transient" ? { kind, code: "pds_unavailable" as const } : { kind };
      const { state, copies } = keyPds(true, SCOPE, failure);
      expect(await copies.status(DID)).toEqual(
        kind === "transient" ? "unavailable" : { available: false, writable: false, savedAt: null, keyCount: null },
      );
      expect(await copies.read(DID)).toBe("unavailable");
      expect(await copies.save(DID, file, 1, NOW)).toBe(false);
      expect(await copies.remove(DID)).toBe(false);
      expect(state.requests).toEqual([]);
      expect(state.retryable).toEqual([true, true, false, true]);
    },
  );

  test("a refused replacement keeps the old copy and does not retry the upload or delete its record", async () => {
    const { state, copies } = keyPds();
    expect(await copies.save(DID, file, 1, NOW)).toBe(true);
    state.requests.length = 0;
    state.retryable.length = 0;
    state.refusePut = true;
    const next = new TextEncoder().encode('{"v":1,"roomKeys":"newer"}');
    expect(await copies.save(DID, next, 2, NOW)).toBe(false);
    expect(state.requests).toEqual([
      "com.atproto.space.listSpaces",
      "com.atproto.space.getSpace",
      "com.atproto.repo.uploadBlob",
      "com.atproto.space.putRecord",
    ]);
    expect(state.retryable).toEqual([false]);
    expect(state.uploads).toBe(2);
    expect(await copies.read(DID)).toEqual(file);
  });
});

describe("erasing a member's records", () => {
  /** Erases a member who dealt with five people; `cursor` is what the last page of the named list has for one. */
  const eraseAmongPeople = async (cursor: (list: string) => string | undefined = () => undefined) => {
    const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
    const CAT = "did:plc:cccccccccccccccccccccccc";
    const GONE = "did:plc:dddddddddddddddddddddddd";
    const PENDING = "did:plc:eeeeeeeeeeeeeeeeeeeeeeee";
    const ODD = "did:plc:gggggggggggggggggggggggg";
    const inbox = (did: string) => `at:space/${did}/sh.unset.space.inbox/self`;
    const own = (type: string) => `at:space/${DID}/${type}/self`;
    // What the member wrote, by space and collection.
    const written = new Map<string, string[]>([
      [`${own("sh.unset.space.private")} sh.unset.graph.follow`, [BOB]],
      [`${own("sh.unset.space.private")} sh.unset.graph.answer`, [`friend:${GONE}`]],
      [`${inbox(BOB)} sh.unset.graph.followRequest`, ["self"]],
      [`${inbox(BOB)} sh.unset.graph.notice`, ["3n1", "3n2"]],
      [`${inbox(CAT)} sh.unset.graph.notice`, ["3n3"]],
      [`${inbox(PENDING)} sh.unset.graph.notice`, ["3n4"]],
      // A delivery off its lexicon still says whom it went to; one that names nobody is not the end of the erasure.
      [`${inbox(ODD)} sh.unset.graph.notice`, ["3n5"]],
      [`${own("sh.unset.space.private")} sh.unset.graph.delivery`, ["attempt", "off", "unreadable"]],
    ]);
    const values: Record<string, unknown> = {
      attempt: {
        $type: "sh.unset.graph.delivery",
        subject: PENDING,
        kind: "friendEnded",
        createdAt: "2026-12-05T12:00:00.000Z",
      },
      off: JSON.parse(`{"__proto__": {}, "subject": "${ODD}"}`),
      unreadable: JSON.parse('{"__proto__": {}}'),
    };
    const drop = (at: string, rkey: string) =>
      written.set(
        at,
        (written.get(at) ?? []).filter((key) => key !== rkey),
      );
    const cleared: string[] = [];
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    const fetchHandler = async (path: string, init: RequestInit) => {
      const url = new URL(path, "https://pds.example");
      const nsid = url.pathname.slice("/xrpc/".length);
      const query = (name: string) => url.searchParams.get(name) ?? "";
      switch (nsid) {
        case "com.atproto.space.listSpaces":
          return json({ spaces: [{ space: own(query("spaceType")) }] });
        case "com.atproto.memberspace.listMembers":
          return json({
            members:
              query("space") === own("sh.unset.space.followers") && query("cursor") === ""
                ? [{ did: CAT, read: true, write: false }]
                : [],
            cursor: cursor("members"),
          });
        case "com.atproto.space.listRecords": {
          // A sign-in may not list there (authSpaces.json: create, update and delete).
          if (!query("space").includes(DID)) return json({ error: "InsufficientScope", message: "read_self" }, 403);
          const keys = written.get(`${query("space")} ${query("collection")}`) ?? [];
          return json({
            records: query("cursor") === "" ? keys.map((rkey) => ({ rkey, cid: CID, value: values[rkey] })) : [],
            cursor: cursor(query("collection")),
          });
        }
        case "com.atproto.space.clearRecords": {
          const { space, repo } = JSON.parse(init.body as string) as Record<string, string>;
          expect(repo).toBe(DID);
          cleared.push(String(space));
          for (const at of written.keys()) if (at.startsWith(`${space} `)) written.set(at, []);
          return json({});
        }
        case "com.atproto.space.applyWrites": {
          const body = JSON.parse(init.body as string) as {
            space: string;
            writes: { collection: string; rkey: string }[];
          };
          for (const { collection, rkey } of body.writes) drop(`${body.space} ${collection}`, rkey);
          return json({ results: [] });
        }
        default:
          return json({ error: "MethodNotImplemented" }, 501);
      }
    };
    const agent = {
      fetchHandler,
      com: { atproto: { repo: { describeRepo: async () => ({ data: { collections: [] } }) } } },
    } as unknown as Agent;
    const pdsCall = (async (_ctx: unknown, _did: unknown, op: PdsOperation<unknown>) => ({
      kind: "ok",
      value: await op(agent, memberClient(agent, DID)),
    })) as never;
    const said = await createMemberRecordsCleanup(pdsCall)(DID).catch((error: unknown) => error);
    const people = [BOB, CAT, GONE, PENDING, ODD].map(inbox).sort();
    return { said, people, cleared: cleared.sort(), left: [...written.values()].flat() };
  };

  test("their requests and notices in the inboxes of the people they dealt with go first", async () => {
    const { said, people, cleared, left } = await eraseAmongPeople();
    expect(said).toBe("ok");
    expect(left).toEqual([]);
    expect(cleared).toEqual(people);
  });

  // Someone it did not name may have an inbox with something in it.
  test.each(["sh.unset.graph.follow", "sh.unset.graph.delivery", "sh.unset.graph.block", "members"])(
    "is not done where the list of %s does not say that it ended",
    async (list) => {
      for (const end of ["", "again"])
        expect((await eraseAmongPeople((asked) => (asked === list ? end : undefined))).said).toBeInstanceOf(
          UnclearEndError,
        );
    },
  );
});

describe("erasing what lies in the member's own spaces", () => {
  const [FENCE, VALUE] = ["sh.unset.fence", "sh.unset.plugin.value"];
  const PLUGINS = "sh.unset.space.plugin";
  const spaceAt = (n: number) => `at:space/${DID}/${PLUGINS}/p${String(n).padStart(3, "0")}:did:web:a.example`;
  /** As one is once its values are deleted. */
  const EMPTIED = [`${FENCE}/first`, `${FENCE}/3aaaaaaaaaaaa`];

  type Asked = { readonly nsid: string; readonly space: string; readonly collection: string | null };
  /**
   * Their PDS, behind the real pdsCall and XRPC client, with these records (`collection/rkey`) in each space. `before`
   * runs ahead of each answer, and may give another; `cursor` is what the last page of a list has for one.
   */
  function world(
    held: readonly (readonly string[])[],
    {
      before = () => undefined,
      cursor = () => undefined,
    }: {
      readonly before?: (
        asked: Asked,
        records: Map<string, Set<string>>,
      ) => Response | undefined | Promise<Response | undefined>;
      readonly cursor?: (asked: Asked) => string | undefined;
    } = {},
    timeoutMs?: number,
  ) {
    const records = new Map(held.map((keys, n) => [spaceAt(n), new Set(keys)]));
    const asked: Asked[] = [];
    let [now, most] = [0, 0];
    const answer = (one: Asked, url: URL, body: Record<string, unknown>): object => {
      const query = (name: string) => url.searchParams.get(name);
      switch (one.nsid) {
        case "com.atproto.space.listSpaces":
          return {
            spaces: query("spaceType") === PLUGINS ? [...records.keys()].map((space) => ({ space })) : [],
            cursor: cursor(one),
          };
        case "com.atproto.space.listRecords": {
          const all = [...(records.get(one.space) ?? [])].map((at) => at.split("/") as [string, string]);
          const listed = all.filter(([collection]) => one.collection === null || one.collection === collection);
          const from = Number(query("cursor") ?? 0);
          const to = from + Number(query("limit"));
          return {
            records: listed.slice(from, to).map(([collection, rkey]) => ({ collection, rkey, cid: CID })),
            cursor: to < listed.length ? String(to) : cursor(one),
          };
        }
        case "com.atproto.space.applyWrites":
          for (const { collection, rkey } of body.writes as { collection: string; rkey: string }[])
            records.get(one.space)?.delete(`${collection}/${rkey}`);
          return {};
        case "com.atproto.repo.describeRepo":
          return { handle: "a.test", did: DID, didDoc: {}, collections: [], handleIsCorrect: true };
        default:
          return {};
      }
    };
    const { pdsCall } = createPdsCall({
      client: {
        restore: async () => ({
          async fetchHandler(path, init) {
            const url = new URL(path, "https://pds.test");
            const text = typeof init.body === "string" ? init.body : await new Response(init.body).text();
            const body = text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
            const space = url.searchParams.get("space") ?? (body.space as string | undefined) ?? "";
            const writes = body.writes as { collection: string }[] | undefined;
            const collection = url.searchParams.get("collection") ?? writes?.[0]?.collection ?? null;
            const one = { nsid: url.pathname.slice("/xrpc/".length), space, collection };
            asked.push(one);
            now += 1;
            most = Math.max(most, now);
            await Promise.resolve();
            now -= 1;
            return (await before(one, records)) ?? Response.json(answer(one, url, body));
          },
        }),
      },
      forgetGrant: async () => undefined,
      tokenSetRemains: async () => true,
      attempt: (use) => use(),
      log: { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined },
    });
    return {
      asked,
      /** The most calls under way together. */
      most: () => most,
      left: () => [...records.values()].flatMap((keys) => [...keys]),
      erase: createMemberRecordsCleanup(pdsCall, timeoutMs, [PLUGINS]),
    };
  }
  const listsWhole = ({ nsid, collection }: Asked) => nsid === "com.atproto.space.listRecords" && collection === null;

  test("comes to its end with a hundred emptied ones before the one with something in it", async () => {
    const held = [...Array.from({ length: 100 }, () => EMPTIED), [...EMPTIED, `${VALUE}/k.k`]];
    // As far as a minute goes with a server that takes some 80 ms for a call, one at a time.
    const inAMinute = 700;
    const stop = new AbortController();
    const w = world(held, { before: () => void (w.asked.length > inAMinute && stop.abort()) });
    expect(await w.erase(DID, stop.signal)).toBe("ok");
    expect(w.left()).toEqual([]);
    expect(w.most()).toBeLessThanOrEqual(8);
  });

  test("asks an empty one for its fence and twice for all that is in it, and no more", async () => {
    const w = world([[]]);
    expect(await w.erase(DID)).toBe("ok");
    expect(w.asked.filter(({ space }) => space !== "").map(({ collection }) => collection)).toEqual([
      FENCE,
      null,
      null,
    ]);
  });

  test("deletes the fence before anything is looked for, and a type of ours it does not know as well", async () => {
    const w = world([[...EMPTIED, "sh.unset.gone.since/1", "com.example.other/1"]]);
    expect(await w.erase(DID)).toBe("ok");
    // Another app's own record is not ours to delete.
    expect(w.left()).toEqual(["com.example.other/1"]);
    const deleted = w.asked.findIndex(({ nsid }) => nsid === "com.atproto.space.applyWrites");
    expect(w.asked[deleted]?.collection).toBe(FENCE);
    expect(deleted).toBeLessThan(w.asked.findIndex(listsWhole));
  });

  test("is not done when a record turns up after it looked", async () => {
    let looks = 0;
    const w = world([[`${VALUE}/k.a`]], {
      before(one, records) {
        if (listsWhole(one) && (looks += 1) === 2) records.get(spaceAt(0))?.add("sh.unset.card/late");
        return undefined;
      },
    });
    expect(await w.erase(DID)).toBe("failed");
    expect(w.left()).toEqual(["sh.unset.card/late"]);
    expect(await w.erase(DID)).toBe("ok");
    expect(w.left()).toEqual([]);
  });

  test("says why a try did not finish and how many of the spaces it did, and never whose", async () => {
    const why: unknown[] = [];
    const erase = (w: ReturnType<typeof world>, stop?: AbortSignal) =>
      w.erase(DID, stop, undefined, undefined, (reason) => why.push(reason));
    const kept = [[], [`${VALUE}/k.a`]];
    const down = ({ nsid }: Asked) =>
      nsid === "com.atproto.space.applyWrites" ? Response.json({ error: "Down" }, { status: 503 }) : undefined;
    expect(await erase(world(kept, { before: down }))).toBe("failed");
    expect(await erase(world(kept, { cursor: ({ collection }) => (collection === VALUE ? "" : undefined) }))).toBe(
      "failed",
    );
    const slow = world(kept, { before: () => Bun.sleep(60_000).then(() => undefined) }, 20);
    expect(await erase(slow)).toBe("failed");
    expect(why).toEqual([
      { reason: "pds_unavailable", count: 1 },
      { reason: "unclear_end", count: 1 },
      { reason: "time_up", count: 0 },
    ]);
    // Whoever stopped it knows why.
    expect(await erase(world(kept), AbortSignal.abort())).toBe("failed");
    expect(await erase(world(kept))).toBe("ok");
    expect(why).toHaveLength(3);
  });

  test("is not done when a delete is refused, and says so however many others went", async () => {
    const w = world([[`${VALUE}/k.a`], [`${VALUE}/k.b`], [`${VALUE}/k.c`]], {
      before: ({ nsid, space }) =>
        nsid === "com.atproto.space.applyWrites" && space === spaceAt(1)
          ? Response.json({ error: "InternalServerError" }, { status: 500 })
          : undefined,
    });
    expect(await w.erase(DID)).toBe("failed");
    expect(w.left()).toEqual([`${VALUE}/k.b`]);
  });

  describe.each([
    ["an empty cursor", ""],
    ["the same cursor over and over", "again"],
  ])("where a list ends with %s", (_what, end) => {
    const KEPT = [[`${VALUE}/k.a`, "sh.unset.card/1"]];

    test("the list of all: every type it knows goes, and it is not done", async () => {
      const w = world(KEPT, { cursor: (one) => (listsWhole(one) ? end : undefined) });
      expect(await w.erase(DID)).toBe("failed");
      expect(w.left()).toEqual([]);
      const types = new Set(w.asked.filter(({ space }) => space !== "").map(({ collection }) => collection));
      expect(types).toEqual(new Set([null, ...UNSET_RECORD_COLLECTIONS]));
    });

    test("a type's own list alone: what it names goes with the rest, and it is not done", async () => {
      const w = world(KEPT, { cursor: ({ collection }) => (collection === VALUE ? end : undefined) });
      expect(await w.erase(DID)).toBe("failed");
      expect(w.left()).toEqual([]);
    });

    test("the last look alone: it is not done", async () => {
      let looks = 0;
      const w = world(KEPT, { cursor: (one) => (listsWhole(one) && (looks += 1) > 1 ? end : undefined) });
      expect(await w.erase(DID)).toBe("failed");
      expect(looks).toBeGreaterThan(1);
    });

    test("the list of the spaces: it is not done", async () => {
      const w = world([[]], { cursor: ({ nsid }) => (nsid === "com.atproto.space.listSpaces" ? end : undefined) });
      expect(await w.erase(DID)).toBe("failed");
    });
  });

  test("deletes what lies in one with more than it reads to find out what is there", async () => {
    const many = Array.from({ length: 10_050 }, (_, n) => `com.example.other/${n}`);
    const w = world([[...many, `${VALUE}/k.a`, "sh.unset.gone.since/1"]]);
    expect(await w.erase(DID)).toBe("ok");
    expect(w.left()).toHaveLength(many.length);
  });
});

describe("clearing a member's records once their sign-in lock is lost", () => {
  const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const FILE_CID = "bafyreiclp443lavogvhj3d2ob2cxbfuscni2k5jk7bebjzg7khl3esabwq";
  const PRIVATE = `at:space/${DID}/sh.unset.space.private/self`;
  const INBOX = `at:space/${BOB}/sh.unset.space.inbox/self`;

  /** Their PDS, behind the real pdsCall and XRPC client; `after` runs once it has answered a call. */
  function world(after: (call: string) => void) {
    const calls: string[] = [];
    let notices = ["n1", "n2", "n3"];
    let follows = [BOB];
    let cards = Array.from({ length: 500 }, (_, at) => `card${at}`);
    const answer = (nsid: string, url: URL, body: Record<string, unknown>): Record<string, unknown> => {
      const query = (name: string) => url.searchParams.get(name);
      const records = (keys: readonly string[]) => ({ records: keys.map((rkey) => ({ rkey, cid: CID })) });
      switch (nsid) {
        case "com.atproto.space.listSpaces":
          return { spaces: query("spaceType") === "sh.unset.space.private" ? [{ space: PRIVATE }] : [] };
        case "com.atproto.space.listRecords":
          return records(query("collection") === "sh.unset.graph.follow" ? follows : []);
        case "com.atproto.space.applyWrites":
          follows = [];
          return {};
        case "com.atproto.space.clearRecords":
          if (body.space === INBOX) notices = [];
          return {};
        case "com.atproto.repo.describeRepo":
          return {
            handle: "a.test",
            did: DID,
            didDoc: {},
            collections: cards.length > 0 ? ["sh.unset.card"] : [],
            handleIsCorrect: true,
          };
        case "com.atproto.repo.listRecords":
          return {
            records: cards.map((rkey) => ({ uri: `at://${DID}/sh.unset.card/${rkey}`, cid: FILE_CID, value: {} })),
          };
        case "com.atproto.repo.applyWrites": {
          const gone = new Set((body.writes as { rkey: string }[]).map((write) => write.rkey));
          cards = cards.filter((rkey) => !gone.has(rkey));
          return {};
        }
        default:
          return {};
      }
    };
    const { pdsCall } = createPdsCall({
      client: {
        restore: async () => ({
          async fetchHandler(path, init) {
            const url = new URL(path, "https://pds.test");
            const nsid = url.pathname.slice("/xrpc/".length);
            calls.push(nsid);
            const body = typeof init.body === "string" ? init.body : await new Response(init.body).text();
            const response = Response.json(
              answer(nsid, url, body === "" ? {} : (JSON.parse(body) as Record<string, unknown>)),
            );
            after(nsid);
            return response;
          },
        }),
      },
      forgetGrant: async () => undefined,
      tokenSetRemains: async () => true,
      attempt: (use) => use(),
      log: { info: () => undefined, warn: () => undefined, error: () => undefined, logError: () => undefined },
    });
    return { calls, left: () => ({ notices, cards: cards.length }), clear: createMemberRecordsCleanup(pdsCall) };
  }

  test("everything goes while it is held", async () => {
    const w = world(() => undefined);
    expect(await w.clear(DID, new AbortController().signal)).toBe("ok");
    expect(w.left()).toEqual({ notices: [], cards: 0 });
  });

  test.each([
    ["finding a space", "com.atproto.space.listSpaces", { notices: ["n1", "n2", "n3"], cards: 500 }],
    ["listing whom they wrote to", "com.atproto.space.listRecords", { notices: ["n1", "n2", "n3"], cards: 500 }],
    ["clearing an inbox", "com.atproto.space.clearRecords", { notices: [], cards: 500 }],
    ["listing their repo", "com.atproto.repo.listRecords", { notices: [], cards: 500 }],
    ["the first deletes in their repo", "com.atproto.repo.applyWrites", { notices: [], cards: 300 }],
  ])("lost at %s, no further call reaches the PDS", async (_when, at, left) => {
    const lost = new AbortController();
    const w = world((call) => {
      if (call === at) lost.abort();
    });
    expect(await w.clear(DID, lost.signal)).toBe("failed");
    const sent = w.calls.length;
    // Long enough for whatever was still running to send its next call.
    await Bun.sleep(50);
    expect(w.calls.slice(sent - 1)).toEqual([at]);
    expect(w.left()).toEqual(left);
  });
});

describe("a clear-out that takes several tries, for a member with a long list of followers", () => {
  const FOLLOWERS = Array.from(
    { length: 60 },
    (_, at) => `did:plc:${String.fromCharCode(98 + (at % 25)).repeat(23)}${"abc"[Math.floor(at / 25)]}`,
  );
  const own = (type: string) => `at:space/${DID}/${type}/self`;

  /** Their PDS, whose follower list stays as it is, and any number of API copies; `stop(n)` ends a try at its nth inbox. */
  function world() {
    const notices = new Set(FOLLOWERS);
    let deliveries: string[] = [];
    let onClear = () => undefined as void;
    let clears = 0;
    const fetchHandler = async (path: string, init: RequestInit) => {
      const url = new URL(path, "https://pds.example");
      const query = (name: string) => url.searchParams.get(name) ?? "";
      switch (url.pathname.slice("/xrpc/".length)) {
        case "com.atproto.space.listSpaces":
          return Response.json({ spaces: [{ space: own(query("spaceType")) }] });
        case "com.atproto.memberspace.listMembers": {
          const all = query("space") === own("sh.unset.space.followers") ? FOLLOWERS : [];
          return Response.json({ members: all.map((did) => ({ did, read: true, write: false })) });
        }
        case "com.atproto.space.listRecords": {
          const theirs =
            query("space") === own("sh.unset.space.private") && query("collection") === "sh.unset.graph.delivery";
          const value = (subject: string) => ({
            $type: "sh.unset.graph.delivery",
            subject,
            kind: "friendEnded",
            createdAt: "2026-12-05T12:00:00.000Z",
          });
          const records = theirs ? deliveries.map((did) => ({ rkey: did, cid: CID, value: value(did) })) : [];
          return Response.json({ records });
        }
        case "com.atproto.space.clearRecords": {
          clears += 1;
          onClear();
          notices.delete((JSON.parse(init.body as string) as { space: string }).space.split("/")[1] ?? "");
          return Response.json({});
        }
        case "com.atproto.space.applyWrites":
          deliveries = [];
          return Response.json({ results: [] });
        default:
          return Response.json({ error: "MethodNotImplemented" }, { status: 501 });
      }
    };
    const agent = {
      fetchHandler,
      com: { atproto: { repo: { describeRepo: async () => ({ data: { collections: [] } }) } } },
    } as unknown as Agent;
    const pdsCall = (async (
      _ctx: unknown,
      _did: unknown,
      op: PdsOperation<unknown>,
      { stop }: { stop: AbortSignal },
    ) => {
      const guarded = {
        ...agent,
        fetchHandler: (path: string, init: RequestInit) => {
          stop.throwIfAborted();
          return fetchHandler(path, init);
        },
      } as unknown as Agent;
      return op(guarded, memberClient(guarded, DID)).then(
        (value) => ({ kind: "ok", value }),
        () => ({ kind: "unavailable" }),
      );
    }) as never;
    return {
      notices,
      copy: () => createMemberRecordsCleanup(pdsCall),
      /** A notice sent since: the inbox has it, and the delivery says so. */
      notify: (did: string) => void (notices.add(did), deliveries.push(did)),
      /** One try, out of time at its `inboxes`th inbox. */
      async try(copy: ReturnType<typeof createMemberRecordsCleanup>, inboxes = Number.POSITIVE_INFINITY) {
        const over = new AbortController();
        clears = 0;
        onClear = () => void (clears >= inboxes && over.abort());
        return copy(DID, over.signal);
      },
    };
  }

  test("goes on where it was when two copies of the API take turns, each knowing only its own tries", async () => {
    const w = world();
    const copies = [w.copy(), w.copy()] as const;
    const outcomes: unknown[] = [];
    while (outcomes.at(-1) !== "ok" && outcomes.length < 20)
      outcomes.push(await w.try(copies[outcomes.length % 2] ?? copies[0], 20));
    expect(outcomes.at(-1)).toBe("ok");
    expect(outcomes.length).toBeGreaterThan(2);
    expect([...w.notices]).toEqual([]);
  });

  test("clears an inbox again that got a new notice since the earlier try", async () => {
    const w = world();
    const copy = w.copy();
    expect(await w.try(copy, 40)).toBe("failed");
    const [first = ""] = FOLLOWERS;
    expect(w.notices.has(first)).toBe(false);
    w.notify(first);
    expect(await w.try(copy)).toBe("ok");
    expect([...w.notices]).toEqual([]);
  });
});

test("the erasure reaches every sh.unset record type the lexicons define", async () => {
  const lexicons = new URL("../../../../../../packages/lexicons/lexicons/", import.meta.url).pathname;
  const records: string[] = [];
  for await (const file of new Bun.Glob("sh/unset/**/*.json").scan(lexicons)) {
    const lexicon = (await Bun.file(lexicons + file).json()) as { id: string; defs: { main?: { type?: string } } };
    if (lexicon.defs.main?.type === "record") records.push(lexicon.id);
  }
  expect(records.length).toBeGreaterThan(0);
  // The one record unset writes that is not its own.
  records.push("community.lexicon.bookmarks.bookmark");
  expect([...UNSET_RECORD_COLLECTIONS].sort()).toEqual(records.sort());
});

test("a declaration and a join form in the member's public repo are erased, and another app's record stays", async () => {
  const repo = new Set(["sh.unset.declaration", "sh.unset.atgrp.joinForm", "org.atgrp.declaration"]);
  const agent = {
    fetchHandler: async (path: string) => {
      const url = new URL(path, "https://pds.test");
      const collection = url.searchParams.get("collection") ?? "";
      if (url.pathname.endsWith("listSpaces")) return Response.json({ spaces: [] });
      const records = repo.has(collection) ? [{ uri: `at://${DID}/${collection}/self`, cid: CID, value: {} }] : [];
      return Response.json({ records });
    },
    com: {
      atproto: {
        repo: {
          describeRepo: async () => ({ data: { collections: [...repo] } }),
          applyWrites: async ({ writes }: { writes: { collection: string }[] }) => {
            for (const { collection } of writes) repo.delete(collection);
          },
        },
      },
    },
  } as unknown as Agent;
  const pdsCall = (async (_ctx: unknown, _did: unknown, op: PdsOperation<unknown>) => ({
    kind: "ok",
    value: await op(agent, memberClient(agent, DID)),
  })) as never;
  expect(await createMemberRecordsCleanup(pdsCall)(DID)).toBe("ok");
  expect([...repo]).toEqual(["org.atgrp.declaration"]);
});

describe("friendship protocol provisioning", () => {
  function adapter(failure?: string, repeat = false) {
    const publications: unknown[] = [];
    const queries: string[] = [];
    const inbox = `at:space/${DID}/sh.unset.space.inbox/self`;
    const agent = {
      fetchHandler: async (path: string, init: RequestInit) => {
        const url = new URL(path, "https://pds.test");
        if (url.pathname.endsWith("repo.putRecord")) {
          if (failure !== undefined) return Response.json({ error: failure, message: failure }, { status: 403 });
          publications.push(JSON.parse(init.body as string));
          return Response.json({ uri: `at://${DID}/sh.unset.declaration/self`, cid: CID });
        }
        if (url.pathname.endsWith("listSpaces"))
          return Response.json({ spaces: [{ space: `at:space/${DID}/${url.searchParams.get("spaceType")}/self` }] });
        if (url.pathname.endsWith("getSpace")) return spaceAnswer(url.searchParams.get("space"));
        const cursor = url.searchParams.get("cursor") ?? "";
        queries.push(cursor);
        return Response.json({
          records: [{ rkey: cursor === "" ? "one" : "two", cid: CID, value: {} }],
          ...(cursor === "" || repeat ? { cursor: "next" } : {}),
        });
      },
    } as unknown as Agent;
    const pdsCall = (async (_ctx: unknown, _did: unknown, op: PdsOperation<unknown>) => {
      try {
        return { kind: "ok", value: await op(agent, memberClient(agent, DID)) };
      } catch {
        return { kind: "rejected" };
      }
    }) as never;
    return {
      members: createMemberLists(pdsCall, { warn: () => undefined }),
      own: createPrivateRecords(pdsCall),
      publications,
      queries,
      inbox,
    };
  }
  test("publishes an author-owned declaration that holds only the address when ensuring an inbox", async () => {
    const { members, publications, inbox } = adapter();
    expect(await members.ensure(DID, "sh.unset.space.inbox")).toEqual({ ok: true, value: inbox });
    expect(publications).toEqual([
      {
        repo: DID,
        collection: "sh.unset.declaration",
        rkey: "self",
        record: { $type: "sh.unset.declaration", inbox },
      },
    ]);
  });
  test("an old grant still ensures its inbox; other publication errors fail", async () => {
    const old = adapter("ScopeMissingError");
    expect(await old.members.ensure(DID, "sh.unset.space.inbox")).toEqual({ ok: true, value: old.inbox });
    expect(old.publications).toEqual([]);
    expect((await adapter("InvalidRequest").members.ensure(DID, "sh.unset.space.inbox")).ok).toBe(false);
  });
  test("private queues read every page and never return a partial repeated-cursor result", async () => {
    const good = adapter();
    expect(await good.own.list(DID, "sh.unset.graph.delivery")).toEqual({
      ok: true,
      value: [
        { rkey: "one", cid: CID, value: {} },
        { rkey: "two", cid: CID, value: {} },
      ],
    });
    expect(good.queries).toEqual(["", "next"]);
    const bad = adapter(undefined, true);
    expect((await bad.own.list(DID, "sh.unset.graph.delivery")).ok).toBe(false);
    expect(bad.queries).toEqual(["", "next"]);
  });
});

test("the inbox's barred accounts are those listed with neither read nor write, and lists keep only readers", async () => {
  const BOB = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  const CAT = "did:plc:cccccccccccccccccccccccc";
  const space = (type: string) => `at:space/${DID}/${type}/self`;
  const fetchHandler = async (path: string) => {
    const url = new URL(path, "https://pds.example");
    const query = (name: string) => url.searchParams.get(name) ?? "";
    switch (url.pathname.slice("/xrpc/".length)) {
      case "com.atproto.space.listSpaces":
        return Response.json({ spaces: [{ space: space(query("spaceType")) }] });
      case "com.atproto.memberspace.listMembers":
        return Response.json({
          members: [
            { did: BOB, read: false, write: false },
            { did: CAT, read: true, write: false },
          ],
        });
      default:
        return Response.json({ error: "MethodNotImplemented" }, { status: 501 });
    }
  };
  const agent = { fetchHandler } as unknown as Agent;
  const pdsCall = (async (_ctx: unknown, _did: unknown, op: PdsOperation<unknown>) => ({
    kind: "ok",
    value: await op(agent, memberClient(agent, DID)),
  })) as never;
  const members = createMemberLists(pdsCall, { warn: () => undefined });
  expect(await members.barred(DID)).toEqual({ ok: true, value: [BOB] });
  expect(await members.list(DID, "sh.unset.space.followers")).toEqual({ ok: true, value: [CAT] });
});

test.each(["add", "remove"] as const)(
  "a list says when `%s` took more than one request, as the first may still land",
  async (change) => {
    const listed = async (...statuses: number[]) => {
      const fetchHandler = async (path: string) => {
        const url = new URL(path, "https://pds.example");
        if (url.pathname.endsWith("listSpaces"))
          return Response.json({ spaces: [{ space: `at:space/${DID}/sh.unset.space.followers/self` }] });
        if (url.pathname.endsWith("getSpace")) return spaceAnswer(url.searchParams.get("space"));
        const status = statuses.shift() ?? 200;
        return Response.json(status === 200 ? {} : { error: "UpstreamTimeout" }, { status });
      };
      const { pdsCall } = createPdsCall({
        client: { restore: async () => ({ did: DID, fetchHandler }) },
        attempt: (use) => use(),
        forgetGrant: async () => undefined,
        tokenSetRemains: async () => true,
        log: { warn: () => undefined } as never,
      });
      return createMemberLists(pdsCall, { warn: () => undefined })[change](DID, "sh.unset.space.followers", [
        "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb",
      ]);
    };
    expect(await listed()).toEqual({ ok: true, value: { repeated: false } });
    expect(await listed(504)).toEqual({ ok: true, value: { repeated: true } });
  },
);

describe("a member's records that a later turn may overtake", () => {
  const [BLOCK, FENCE, OTHER] = ["sh.unset.graph.block", "sh.unset.fence", "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"];
  const setUp = () => {
    const w = pds();
    const own = createPrivateRecords(w.pdsCall);
    const fence = () => [...w.state.records.keys()].filter((key) => key.startsWith(FENCE)).toSorted();
    return { ...w, own, fence, there: () => w.state.records.get(`${BLOCK}/${OTHER}`) };
  };
  const block = (n: number) => ({ $type: BLOCK, n });

  test("are answered by their version, the very first too, when the server's answer names none", async () => {
    const { own, state, there } = setUp();
    state.unnamed = true;
    for (const n of [1, 2]) {
      expect(await own.put(DID, BLOCK, OTHER, block(n))).toEqual({ ok: true, value: await recordCid(block(n)) });
      expect(there()).toEqual(block(n));
    }
  });

  test("are made, changed and removed, and each time the fence is ended", async () => {
    const { own, state, fence, there } = setUp();
    const fences = new Set<string>();
    for (const n of [1, 2]) {
      expect(await own.put(DID, BLOCK, OTHER, block(n))).toMatchObject({ ok: true });
      expect(there()).toEqual(block(n));
      fences.add(fence().join());
    }
    for (const _again of [1, 2]) {
      expect(await own.remove(DID, BLOCK, OTHER)).toMatchObject({ ok: true });
      expect(there()).toBeUndefined();
      fences.add(fence().join());
    }
    expect(await own.refuseLate(DID)).toMatchObject({ ok: true });
    fences.add(fence().join());
    expect(fences.size).toBe(5);
    expect(fence()).toHaveLength(2);
    expect(state.created).toBe(1);
  });

  test.each(["put", "remove", "refuseLate"] as const)(
    "are not touched by a removal on its way once a later %s landed",
    async (later) => {
      const { own, state, there } = setUp();
      await own.put(DID, BLOCK, OTHER, block(1));
      const [left, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      state.arrives = async () => {
        state.arrives = undefined;
        left.resolve();
        await arrives.promise;
        // Its lease is gone by now, so nothing more of it leaves.
        state.arrives = () => Promise.reject(new Error("write lease lost"));
      };
      const late = own.remove(DID, BLOCK, OTHER);
      await left.promise;
      if (later === "put") await own.put(DID, BLOCK, OTHER, block(2));
      else if (later === "remove") await own.remove(DID, BLOCK, "someone-else");
      else await own.refuseLate(DID);
      arrives.resolve();
      expect((await late).ok).toBe(false);
      expect(there()).toEqual(block(later === "put" ? 2 : 1));
    },
  );

  test("are removed in one version only, and not by a removal on its way once a later write landed", async () => {
    const { own, state, there } = setUp();
    const saved = await own.put(DID, BLOCK, OTHER, block(1));
    if (!saved.ok) throw new Error(saved.failure);
    expect(await own.removeVersion(DID, BLOCK, OTHER, await recordCid(block(9)))).toEqual({
      ok: true,
      value: "changed",
    });
    expect(there()).toEqual(block(1));
    const [left, arrives] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    state.arrives = async () => {
      state.arrives = undefined;
      left.resolve();
      await arrives.promise;
      state.arrives = () => Promise.reject(new Error("write lease lost"));
    };
    const late = own.removeVersion(DID, BLOCK, OTHER, saved.value);
    await left.promise;
    // Taken away and made again under the same key, as the same version.
    await own.remove(DID, BLOCK, OTHER);
    await own.put(DID, BLOCK, OTHER, block(1));
    arrives.resolve();
    expect((await late).ok).toBe(false);
    expect(there()).toEqual(block(1));
    state.arrives = undefined;
    expect(await own.removeVersion(DID, BLOCK, OTHER, saved.value)).toEqual({ ok: true, value: "removed" });
    expect(await own.removeVersion(DID, BLOCK, OTHER, saved.value)).toEqual({ ok: true, value: "removed" });
    expect(there()).toBeUndefined();
  });

  test("are written all the same when a save of the page lands first, but not for ever", async () => {
    const { own, state, there } = setUp();
    let saves = 0;
    const overtakenBy = (most: number) => async () => {
      if (saves === most) return;
      saves += 1;
      for (const key of state.records.keys())
        if (key.startsWith(FENCE) && !key.endsWith("/first")) state.records.delete(key);
      state.records.set(`${FENCE}/3n3nuu23k2l2${saves}`, {});
    };
    await own.put(DID, BLOCK, OTHER, block(1));
    state.arrives = overtakenBy(2);
    expect(await own.put(DID, BLOCK, OTHER, block(2))).toMatchObject({ ok: true });
    expect([saves, there()]).toEqual([2, block(2)]);
    state.arrives = overtakenBy(100);
    expect(await own.put(DID, BLOCK, OTHER, block(3))).toMatchObject({ ok: false });
    expect(there()).toEqual(block(2));
  });

  test("are neither written nor removed by a sign-in that may not write the fence, which is told so", async () => {
    const { own, state, there } = setUp();
    await own.put(DID, BLOCK, OTHER, block(1));
    state.beforeFence = true;
    const refused = { ok: false, failure: "scope_missing" } as const;
    expect(await own.put(DID, BLOCK, OTHER, block(2))).toEqual(refused);
    expect(await own.remove(DID, BLOCK, OTHER)).toEqual(refused);
    expect(await own.refuseLate(DID)).toEqual(refused);
    expect([there(), state.puts]).toEqual([block(1), 0]);
  });

  test("need no space to have nothing on its way", async () => {
    const { own, state } = setUp();
    expect(await own.refuseLate(DID)).toMatchObject({ ok: true });
    expect(await own.remove(DID, BLOCK, OTHER)).toMatchObject({ ok: true });
    expect([state.created, state.rev]).toEqual([0, 0]);
  });
});

describe("removing a private record as the version it was read at", () => {
  const FOLLOW = "sh.unset.graph.follow";
  async function held() {
    const w = pds();
    const own = createPrivateRecords(w.pdsCall);
    const saved = await own.put(DID, FOLLOW, "a", { $type: FOLLOW, subject: "a" });
    if (!saved.ok) throw new Error(saved.failure);
    return { own, state: w.state, version: saved.value, there: () => w.state.records.has(`${FOLLOW}/a`) };
  }

  test("deletes that version", async () => {
    const { own, version, there } = await held();
    expect(await own.removeVersion(DID, FOLLOW, "a", version)).toEqual({ ok: true, value: "removed" });
    expect(there()).toBe(false);
  });

  test("leaves one written since, and has nothing to do for one that is gone", async () => {
    const { own, state, version, there } = await held();
    expect(await own.removeVersion(DID, FOLLOW, "a", "bafyother")).toEqual({ ok: true, value: "changed" });
    expect(await own.removeVersion(DID, FOLLOW, "b", version)).toEqual({ ok: true, value: "removed" });
    expect(there()).toBe(true);
    state.space = null;
    expect(await own.removeVersion(DID, FOLLOW, "a", version)).toEqual({ ok: true, value: "removed" });
  });
});

describe("several of a member's private records at once", () => {
  const BLOCK = "sh.unset.graph.block";
  test("come from one look for the space, in the order asked, null where there is none", async () => {
    const w = pds();
    w.state.space = SPACE;
    w.state.records.set(`${BLOCK}/a`, { subject: "a" });
    let looks = 0;
    w.state.says.set("listSpaces", () => ((looks += 1), { spaces: [{ space: SPACE }] }));
    const read = await createPrivateRecords(w.pdsCall).getAll(DID, [
      [BLOCK, "b"],
      [BLOCK, "a"],
    ]);
    expect(read).toEqual({
      ok: true,
      value: [null, { value: { subject: "a" }, cid: await recordCid({ subject: "a" }) }],
    } as never);
    expect(looks).toBe(1);
  });

  test("are none for a member with no space, and none at all when one cannot be read", async () => {
    const w = pds();
    const own = createPrivateRecords(w.pdsCall);
    expect(await own.getAll(DID, [[BLOCK, "a"]])).toEqual({ ok: true, value: [null] });
    w.state.space = SPACE;
    w.state.records.set(`${BLOCK}/a`, { subject: "a" });
    w.state.says.set("getRecord", () => {
      throw new Error("no answer");
    });
    expect((await own.getAll(DID, [[BLOCK, "a"]])).ok).toBe(false);
  });
});

describe("in a private space another app opened", () => {
  const [ONE, TWO, THREE] = ["3jzfcijpj2z2a", "3jzfcijpj2z2b", "3jzfcijpj2z2c"] as const;
  const CARD = "sh.unset.card";
  const PAGE = "sh.unset.actor.page";
  const entry = (rkey: string, x = 0) => ({
    uri: `at://${DID}/${CARD}/${rkey}`,
    layout: { x, y: 0, w: 1, h: 1 },
  });
  const page = {
    $type: PAGE,
    visibility: "only-me",
    title: "Mine",
    cards: [entry(ONE), entry(TWO, 1), entry(THREE, 2)],
    createdAt: "2026-12-01T00:00:00.000Z",
  };
  const text = (words: string) => ({ $type: CARD, content: { $type: "sh.unset.md.defs#document", text: words } });

  async function opened(stored: unknown = page) {
    const fake = pds();
    fake.state.space = SPACE;
    fake.state.rev = 1;
    fake.state.records = new Map<string, unknown>([
      [`${PAGE}/self`, stored],
      ...[ONE, TWO, THREE].map((rkey) => [`${CARD}/${rkey}`, text(rkey)] as const),
    ]);
    fake.state.open = true;
    const repo = createSpaceCardRepo(fake.pdsCall);
    const save = async (writes: readonly DocumentWrite[]) => {
      const head = await repo.latestCommit(DID);
      if (!head.ok) throw new Error(head.failure);
      return repo.applyWrites(DID, writes, head.cid);
    };
    const cards = () => [...fake.state.records.keys()].filter((key) => key.startsWith(CARD));
    return { ...fake, save, cards };
  }
  /** What the editor's save of these deletes writes. */
  const deleting = (rkeys: readonly string[], stored: unknown = page): readonly DocumentWrite[] => {
    const cards = rkeys.map((rkey) => ({ op: "delete", rkey }) as const);
    const commit = documentCommit({ did: DID, existingPage: stored, cards, places: [], now: page.createdAt });
    if (!commit.ok) throw new Error(commit.code);
    return commit.writes;
  };

  test("a card is deleted, and its entry on the page with it", async () => {
    const { save, state, cards } = await opened();
    expect((await save(deleting([TWO]))).ok).toBe(true);
    expect(cards()).toEqual([`${CARD}/${ONE}`, `${CARD}/${THREE}`]);
    expect(state.records.get(`${PAGE}/self`)).toEqual({ ...page, cards: [entry(ONE), entry(THREE, 2)] });
  });

  test("every card is deleted at once, also from a page with no date", async () => {
    const { createdAt: _date, ...undated } = page;
    for (const stored of [page, undated]) {
      const { save, cards } = await opened(stored);
      expect((await save(deleting([ONE, TWO, THREE], stored))).ok).toBe(true);
      expect(cards()).toEqual([]);
    }
  });

  const gone: DocumentWrite = { op: "delete", collection: CARD, rkey: ONE };
  const left = [entry(TWO, 1), entry(THREE, 2)];
  const pageOf = (change: object): DocumentWrite => ({
    op: "update",
    collection: PAGE,
    rkey: "self",
    record: { ...page, cards: left, ...change },
  });
  test.each<[string, readonly DocumentWrite[]]>([
    ["moves another card", [gone, pageOf({ cards: [entry(TWO, 3), entry(THREE, 2)] })]],
    ["changes the order", [gone, pageOf({ cards: left.toReversed() })]],
    ["names a card twice", [gone, pageOf({ cards: [...left, entry(THREE, 2)] })]],
    ["names another card", [gone, pageOf({ cards: [...left, entry("3jzfcijpj2z2d")] })]],
    ["changes the page's title", [gone, pageOf({ title: "New" })]],
    ["changes the page's date", [gone, pageOf({ createdAt: "2026-12-02T00:00:00.000Z" })]],
    ["adds a field to the page", [gone, pageOf({ style: { accent: "blue" } })]],
    [
      "changes another card's text",
      [gone, pageOf({}), { op: "update", collection: CARD, rkey: TWO, record: text("x") }],
    ],
    ["adds a card", [gone, pageOf({}), { op: "create", collection: CARD, rkey: "3jzfcijpj2z2d", record: text("x") }]],
    ["only changes a card's text", [{ op: "update", collection: CARD, rkey: TWO, record: text("x") }]],
  ])("a save that %s is not written", async (_what, writes) => {
    const { save, state } = await opened();
    const before = new Map(state.records);
    expect(await save(writes)).toEqual({ ok: false, failure: "failed" });
    expect(state.records).toEqual(before);
  });

  test("a delete built on a page that has changed since is a conflict", async () => {
    const { save, state } = await opened();
    const repoReads = state.records;
    state.arrives = () => Promise.reject(new Error("nothing may be sent"));
    state.says.set("getLatestCommit", () => ({ commit: { rev: revision((state.rev += 1)) } }));
    expect(await save(deleting([ONE]))).toEqual({ ok: false, failure: "conflict" });
    expect(state.records).toBe(repoReads);
  });
});
