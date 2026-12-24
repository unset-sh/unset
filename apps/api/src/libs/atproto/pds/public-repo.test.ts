// A member's public records read whole from their PDS, over a PDS stand-in: only a list that is complete, and that no
// commit changed meanwhile, is an answer, since what it leaves out is taken for deleted.
import { beforeEach, expect, test } from "bun:test";
import { parseDid, type Did } from "../../../shared/identity/index.ts";
import { readPublicRepo } from "./public-repo.ts";

const DID = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const CID = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm";
const OTHER_CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const CARD = "sh.unset.card";
const GALLERY = "sh.unset.gallery";
const [REV, LATER] = ["3n3pfgfshrz2d", "3n3pfgfshrz2e"];
const key = (last: string) => `3n3nteahpxc2${last}`;

let revs: string[];
let lists: Record<string, Response | object>;
beforeEach(() => {
  revs = [REV, REV];
  lists = {};
});
const entry = (collection: string, rkey: string, did: string = DID) => ({
  uri: `at://${did}/${collection}/${rkey}`,
  cid: CID,
  value: { $type: collection, text: rkey },
});
const read = (...collections: string[]) =>
  readPublicRepo(
    (input) => {
      const { pathname, searchParams } = new URL(input instanceof Request ? input.url : input);
      if (pathname.endsWith("getLatestCommit")) {
        const rev = revs.shift();
        return Promise.resolve(
          rev === undefined ? new Response(null, { status: 503 }) : Response.json({ cid: CID, rev }),
        );
      }
      const answer = lists[`${searchParams.get("collection")} ${searchParams.get("cursor") ?? ""}`.trim()];
      if (answer instanceof Response) return Promise.resolve(answer);
      return Promise.resolve(Response.json(answer ?? { records: [] }));
    },
    new URL("https://pds.example"),
    DID,
    collections,
    new AbortController().signal,
  );

test("every page of every collection asked for, at the revision they were read at", async () => {
  lists[CARD] = { records: [entry(CARD, key("a"))], cursor: "next" };
  lists[`${CARD} next`] = { records: [entry(CARD, key("b"))] };
  expect(await read(CARD, GALLERY)).toEqual({
    ok: true,
    rev: REV,
    records: [
      { collection: CARD, rkey: key("a"), cid: CID, value: { $type: CARD, text: key("a") } },
      { collection: CARD, rkey: key("b"), cid: CID, value: { $type: CARD, text: key("b") } },
    ],
  });
});

test("a repo that changed while it was read is no answer", async () => {
  revs = [REV, LATER];
  expect(await read(CARD)).toEqual({ ok: false, reason: "changed" });
});

test.each([
  ["a later page fails", () => (lists[`${CARD} next`] = new Response(null, { status: 502 }))],
  ["a page holds no list", () => (lists[`${CARD} next`] = {})],
  [
    "an entry is another account's",
    () => (lists[`${CARD} next`] = { records: [entry(CARD, key("b"), "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb")] }),
  ],
  [
    "a key comes twice with different versions",
    () => (lists[`${CARD} next`] = { records: [{ ...entry(CARD, key("a")), cid: OTHER_CID }] }),
  ],
  ...[undefined, null, "text", {}].map((value): [string, () => unknown] => [
    `an entry has ${JSON.stringify(value) ?? "nothing"} for its record`,
    () => (lists[`${CARD} next`] = { records: [{ ...entry(CARD, key("b")), value }] }),
  ]),
  ["the revision cannot be read", () => (revs = [])],
  ["the revision cannot be read again", () => (revs = [REV])],
])("part of a repo is no answer: %s", async (_what, break_) => {
  lists[CARD] = { records: [entry(CARD, key("a"))], cursor: "next" };
  break_();
  expect(await read(CARD)).toEqual({ ok: false, reason: "unavailable" });
});

test("a PDS that goes on without end is left once the time is over, and what was asked of it ends", async () => {
  const over = new AbortController();
  let ended = 0;
  const silent = (_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        ended += 1;
        reject(new Error("ended"));
      });
    });
  const reading = readPublicRepo(silent, new URL("https://pds.example"), DID, [CARD], over.signal);
  await Bun.sleep(20);
  over.abort();
  expect(await Promise.race([reading, Bun.sleep(1_000).then(() => "still waiting")])).toEqual({
    ok: false,
    reason: "unavailable",
  });
  expect(ended).toBe(1);
});

test.each([
  ["an empty page repeats its cursor", { records: [], cursor: "next" }],
  ["a page's cursor is empty", { records: [entry(CARD, key("b"))], cursor: "" }],
  ["an empty page's cursor is empty", { records: [], cursor: "" }],
])("a list that does not say it ended is no answer, and says so: %s", async (_what, last) => {
  lists[CARD] = { records: [entry(CARD, key("a"))], cursor: "next" };
  lists[`${CARD} next`] = last;
  expect(await read(CARD)).toEqual({ ok: false, reason: "unclear_end" });
});
