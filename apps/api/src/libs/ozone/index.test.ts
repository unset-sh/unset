import { describe, expect, test } from "bun:test";
import type { Did } from "../../shared/identity/index.ts";
import { createOzoneCheck } from "./index.ts";

const MOD = "did:plc:moderation00000000000000";
const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const RECORD = `at://${OWNER}/sh.unset.embed.image/3jzfcijpj2z2a`;
const OTHER = `at://${OWNER}/sh.unset.embed.image/3jzfcijpj2z2b`;
const NOW = new Date("2026-12-02T12:00:00.000Z");
const label = (val: string, extra: Record<string, unknown> = {}) => ({
  src: MOD,
  uri: RECORD,
  val,
  cts: "2026-12-02T10:00:00.000Z",
  ...extra,
});

type Page = { readonly labels: readonly object[]; readonly cursor?: string };

/** An Ozone that answers with `pages`, one after the other, and the last again after that. */
const answering = (...pages: readonly (Page | Response | Error)[]) => {
  const asked: Request[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const page = pages[Math.min(asked.length, pages.length - 1)];
    asked.push(input instanceof Request ? new Request(input, init) : new Request(String(input), init));
    if (page instanceof Error) throw page;
    return page instanceof Response ? page.clone() : Response.json(page);
  };
  const check = createOzoneCheck({ origin: "http://ozone:3000", source: MOD, fetch, now: () => NOW });
  return {
    asked,
    account: () => check(OWNER, new Uint8Array()),
    picture: () => check(OWNER, new Uint8Array(), RECORD),
  };
};
/** The labels as Ozone 0.10.9 gives them: a short page with a cursor, then an empty one without. */
const holding = (...labels: object[]) => answering({ labels, cursor: "7" }, { labels: [] });

describe("createOzoneCheck", () => {
  test("asks once about an account and a record without labels, from our moderation service, with no credential", async () => {
    const ozone = answering({ labels: [] });
    expect(await ozone.picture()).toBe("clear");
    expect(ozone.asked).toHaveLength(1);
    const url = new URL(ozone.asked[0]?.url ?? "");
    expect(url.pathname).toBe("/xrpc/com.atproto.label.queryLabels");
    expect(url.searchParams.getAll("uriPatterns")).toEqual([OWNER, RECORD]);
    expect(url.searchParams.getAll("sources")).toEqual([MOD]);
    expect(ozone.asked[0]?.headers.has("authorization")).toBe(false);
  });

  test("a blocking label on the owner or on the picture refuses; another label does not", async () => {
    expect(await holding(label("!takedown")).picture()).toBe("refused");
    expect(await holding(label("graphic-media", { uri: OWNER })).picture()).toBe("refused");
    expect(await holding(label("!suspend", { uri: OWNER })).account()).toBe("refused");
    expect(await holding(label("spoiler")).picture()).toBe("clear");
  });

  test("a label on another subject, or from another issuer, does not count", async () => {
    expect(await holding(label("!takedown")).account()).toBe("clear");
    expect(await holding(label("!takedown", { uri: OTHER })).picture()).toBe("clear");
    expect(await holding(label("!hide", { src: "did:plc:someoneelse0000000000000" })).picture()).toBe("clear");
    // Neither does its negation end ours.
    const others = { neg: true, cts: "2026-12-02T11:00:00.000Z" };
    expect(await holding(label("porn"), label("porn", { ...others, uri: OTHER })).picture()).toBe("refused");
    expect(
      await holding(label("porn"), label("porn", { ...others, src: "did:plc:someoneelse0000000000000" })).picture(),
    ).toBe("refused");
  });

  test("the latest label per subject and value counts; a negation or an expiry ends it", async () => {
    const negated = label("!takedown", { neg: true, cts: "2026-12-02T11:00:00.000Z" });
    expect(await holding(label("!takedown"), negated).picture()).toBe("clear");
    expect(await holding(negated, label("!takedown")).picture()).toBe("clear");
    expect(await holding(negated, label("!takedown", { cts: "2026-12-02T11:30:00.000Z" })).picture()).toBe("refused");
    expect(await holding(negated, label("porn")).picture()).toBe("refused");
    expect(await holding(label("porn", { exp: "2026-12-02T11:30:00.000Z" })).picture()).toBe("clear");
    expect(await holding(label("porn", { exp: "2026-12-02T12:30:00.000Z" })).picture()).toBe("refused");
  });

  test("reads on to the page without a cursor, and decides on all of them", async () => {
    const harmless = holding(label("spoiler"));
    expect(await harmless.picture()).toBe("clear");
    expect(harmless.asked.map(({ url }) => new URL(url).searchParams.get("cursor"))).toEqual([null, "7"]);

    const first = { labels: [label("!takedown")], cursor: "7" };
    const negated = label("!takedown", { neg: true, cts: "2026-12-02T11:00:00.000Z" });
    expect(await answering(first, { labels: [negated], cursor: "8" }, { labels: [] }).picture()).toBe("clear");
    const late = [
      { labels: [label("spoiler")], cursor: "7" },
      { labels: [label("porn")], cursor: "8" },
    ];
    expect(await answering(...late, { labels: [] }).picture()).toBe("refused");
  });

  test("labels that may not all have been read are no answer", async () => {
    const page = { labels: [label("spoiler")], cursor: "7" };
    const many = (count: number) => Array.from({ length: count }, () => label("spoiler"));
    const repeating = answering(page);
    expect(await repeating.picture()).toBe("unavailable");
    expect(repeating.asked).toHaveLength(2);
    expect(await answering({ labels: [], cursor: "7" }).picture()).toBe("unavailable");
    expect(await answering({ labels: many(250) }).picture()).toBe("unavailable");
    expect(await answering({ labels: many(249) }).picture()).toBe("clear");
    expect(
      await answering({ labels: many(125), cursor: "7" }, { labels: many(125), cursor: "8" }, { labels: [] }).picture(),
    ).toBe("unavailable");
    expect(await answering(page, new Response("down", { status: 502 })).picture()).toBe("unavailable");
    expect(await answering(page, new Error("down")).picture()).toBe("unavailable");
  });

  test("an answer that breaks the lexicon is no answer", async () => {
    // The lexicon's own check lets a 60th second through, which is no time to compare.
    const times = ["yesterday", "2026-12-02T10:00:60Z"].map((cts) => [label("spoiler", { cts })]);
    for (const labels of [undefined, "none", [{ val: "porn" }], ...times])
      expect(await answering(Response.json({ labels })).picture()).toBe("unavailable");
    expect(await answering(new Response("<html>")).picture()).toBe("unavailable");
  });

  test("every page shares one deadline", async () => {
    let asked = 0;
    const slow = async (input: string | URL | Request, init?: RequestInit) => {
      const signal = input instanceof Request ? input.signal : init?.signal;
      const cursor = String(++asked);
      await Promise.race([
        Bun.sleep(60),
        new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("late")), { once: true })),
      ]);
      return Response.json({ labels: [label("spoiler")], cursor });
    };
    const check = createOzoneCheck({ origin: "http://ozone:3000", source: MOD, fetch: slow, withinMs: 150 });
    expect(await check(OWNER, new Uint8Array(), RECORD)).toBe("unavailable");
    expect(asked).toBeLessThan(5);
  });
});
