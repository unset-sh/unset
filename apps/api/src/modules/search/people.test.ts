import { describe, expect, jest, test } from "bun:test";
import type { Did, Handle, HandleVerdict } from "../../shared/identity/index.ts";
import { MAX_PEOPLE } from "./contracts.ts";
import { createPeopleSearch, personOf, type PersonCandidate } from "./people.ts";

const ADA = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;

describe("a person found", () => {
  test("shows the name and description the lexicon allows", () => {
    const value = { displayName: "Ada", description: "Hi" };
    expect(personOf({ did: ADA, value }, { status: "invalid" })).toEqual({ did: ADA, ...value });
    expect(personOf({ did: ADA, value: { displayName: 3 } }, { status: "invalid" })).toEqual({ did: ADA });
  });

  test("shows a chosen picture, and none for a stored generated avatar", () => {
    const blob = (link: string) => ({ $type: "blob", ref: { $link: link }, mimeType: "image/png", size: 10 });
    const generatedAvatar = { scheme: "ascii-framed-v1", circleDark: blob("bafkreicircle") };
    const find = (avatar: unknown) => personOf({ did: ADA, value: { generatedAvatar, avatar } }, { status: "invalid" });
    expect(find(blob("bafkreicircle"))).toEqual({ did: ADA });
    expect(find(blob("bafkreichosen"))).toEqual({ did: ADA, avatar: "bafkreichosen" });
  });

  test("is named only by a handle that verifies", () => {
    const row = { did: ADA, value: {} };
    const handle = "ada.unset.sh" as Handle;
    expect(personOf(row, { status: "verified", handle })).toEqual({ did: ADA, handle });
    expect(personOf(row, { status: "unavailable" })).toEqual({ did: ADA });
    expect(personOf(row, { status: "last_known", handle })).toEqual({ did: ADA, lastHandle: handle });
  });
});

describe("a search for people", () => {
  const verified = (handle: string): HandleVerdict => ({ status: "verified", handle: handle as Handle });
  const didAt = (at: number) => `did:plc:${String.fromCharCode(97 + at).repeat(24)}` as Did;
  const HERE = async () => new URL("https://pds.test");
  /** Searches an index of `rows` accounts, all found by their indexed handle alone unless `byHandle` says otherwise. */
  const searching = (
    rows: number,
    handleOf: (did: Did) => Promise<HandleVerdict>,
    byHandle = true,
    pdsOf: (did: Did) => Promise<URL> = HERE,
  ) => {
    const all = Array.from({ length: rows }, (_, at): PersonCandidate => ({ did: didAt(at), value: {}, byHandle }));
    const index = {
      people: async (_words: string | null, limit: number, excluded: readonly string[], offset: number) =>
        all.filter(({ did }) => !excluded.includes(did)).slice(offset, offset + limit),
    };
    return createPeopleSearch(index, { handleOf, pdsOf }, (pds) => pds.hostname === "pds.test");
  };

  test("whose first page nobody is left on still says that another follows", async () => {
    const search = searching(MAX_PEOPLE + 1, async (did) =>
      verified(did === didAt(MAX_PEOPLE) ? "heron.net" : "x.net"),
    );
    expect(await search("heron", [], 1, "updated")).toEqual({ people: [], more: true });
    expect(await search("heron", [], 2, "updated")).toEqual({
      people: [{ did: didAt(MAX_PEOPLE), handle: "heron.net" }],
      more: false,
    });
  });

  test("lists each person on one page only, and a last page that is full names no other", async () => {
    const search = searching(MAX_PEOPLE + 2, async () => verified("heron.net"), false);
    const [first, second] = [await search(null, [], 1, "updated"), await search(null, [], 2, "updated")];
    expect([first.people.length, first.more, second.people.length, second.more]).toEqual([MAX_PEOPLE, true, 2, false]);
    expect(new Set([...first.people, ...second.people].map(({ did }) => did)).size).toBe(MAX_PEOPLE + 2);
    expect((await search(null, [didAt(0), didAt(1)], 1, "updated")).more).toBe(false);
  });

  test("leaves out someone whose handle changed, unless their name or description holds the words", async () => {
    const renamed = async () => verified("wren.net");
    expect((await searching(1, renamed)("heron", [], 1, "updated")).people).toEqual([]);
    expect((await searching(1, renamed)("WREN", [], 1, "updated")).people).toHaveLength(1);
    expect((await searching(1, renamed, false)("heron", [], 1, "updated")).people).toHaveLength(1);
  });

  test("leaves out someone on a server the index does not cover, or whose server cannot be told, and asks once for each shown", async () => {
    const asked: Did[] = [];
    const pdsOf = async (did: Did) => {
      asked.push(did);
      if (did === didAt(1)) throw new Error("the directory is away");
      return new URL(did === didAt(0) ? "https://elsewhere.test" : "https://pds.test");
    };
    const search = searching(MAX_PEOPLE + 2, async () => verified("heron.net"), false, pdsOf);
    const { people, more } = await search(null, [], 1, "updated");
    expect(people.map(({ did }) => did)).toEqual(Array.from({ length: MAX_PEOPLE - 2 }, (_, at) => didAt(at + 2)));
    expect(more).toBe(true);
    expect(asked).toHaveLength(MAX_PEOPLE);
  });

  test("waits two seconds for a server, then leaves the person out", async () => {
    jest.useFakeTimers();
    try {
      const search = searching(
        1,
        async () => verified("heron.net"),
        false,
        () => new Promise<URL>(() => {}),
      );
      const answer = search(null, [], 1, "updated");
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      jest.advanceTimersByTime(2_000);
      expect((await answer).people).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("waits two seconds for a handle, then shows the person without one, or not at all when only it found them", async () => {
    jest.useFakeTimers();
    try {
      const never = () => new Promise<HandleVerdict>(() => {});
      const answers: unknown[] = [];
      for (const byHandle of [false, true])
        void searching(1, never, byHandle)("heron", [], 1, "updated").then(({ people }) => answers.push(people));
      const pass = async (ms: number) => {
        jest.advanceTimersByTime(ms);
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      };
      await pass(0);
      await pass(1_999);
      expect(answers).toEqual([]);
      await pass(1);
      expect(answers).toEqual([[{ did: didAt(0) }], []]);
    } finally {
      jest.useRealTimers();
    }
  });
});
