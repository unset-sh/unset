// What the screening job counts, and that nothing it could not screen counts as shown.
import { expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import type { FoundPictureScreen, ScreenCounts } from "./contracts.ts";
import { screenLater } from "./page-pictures.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const GROUP = "did:plc:gggggggggggggggggggggggg" as Did;
const FILE = { ok: true, bytes: new Uint8Array([1]) } as const;
type Read = Parameters<typeof screenLater>[0]["read"];

/** A job with `most` tries an hour for an account: what its runs read, and whom they were counted for. */
function job({ read, screen, most = 300 }: { read: Read; screen: FoundPictureScreen; most?: number }) {
  const counted = new Map<string, number>();
  const seen = { reads: 0, limited: 0, counted };
  const counts: ScreenCounts = {
    async start(account) {
      const used = counted.get(account) ?? 0;
      if (used >= most) return "account";
      counted.set(account, used + 1);
      return { giveBack: async () => void counted.set(account, (counted.get(account) ?? 0) - 1) };
    },
  };
  const run = screenLater({
    read: (at) => ((seen.reads += 1), read(at)),
    screen,
    counts,
    serverOf: async () => "pds.example",
    limited: () => void (seen.limited += 1),
  });
  const once = (id: string) =>
    run(id, new AbortController().signal).then(
      (done) => done ?? "done",
      () => "again",
    );
  return { seen, once };
}
const repo = (rkey: number) => `repo ${OWNER} ${String(rkey)} cid`;

test("a server that does not answer uses up its member's tries", async () => {
  const { seen, once } = job({
    read: async () => ({ ok: false, reason: "unavailable" }),
    screen: async () => ({ ok: true, bytes: FILE.bytes }),
  });
  for (let rkey = 0; rkey < 1_000; rkey++) await once(repo(rkey));
  expect([seen.reads, seen.limited]).toEqual([300, 700]);
});

test("a picture the image worker failed on is counted too", async () => {
  const { seen, once } = job({
    read: async () => FILE,
    screen: async () => ({ ok: false, reason: "unavailable" }),
    most: 2,
  });
  expect([await once(repo(1)), await once(repo(1)), await once(repo(1))]).toEqual(["again", "again", "done"]);
  expect([seen.reads, seen.limited]).toEqual([2, 1]);
});

test("a picture the image worker had no turn for costs nothing", async () => {
  const { seen, once } = job({
    read: async () => FILE,
    screen: async () => ({ ok: false, reason: "unavailable", noTurn: true }),
    most: 1,
  });
  for (let n = 0; n < 5; n++) expect(await once(repo(1))).toBe("again");
  expect([seen.reads, seen.limited, seen.counted.get(OWNER)]).toEqual([5, 0, 0]);
});

test("a picture on a community's tab counts for its reader, whose own server is asked, not for the community", async () => {
  const { seen, once } = job({
    read: async () => ({ ok: false, reason: "unavailable" }),
    screen: async () => ({ ok: true, bytes: FILE.bytes }),
  });
  await once(`tab ${GROUP} 1 cid ${OWNER}`);
  expect([seen.counted.get(OWNER), seen.counted.get(GROUP)]).toEqual([1, undefined]);
});
