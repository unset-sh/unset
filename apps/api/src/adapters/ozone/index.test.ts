import { describe, expect, test } from "bun:test";
import type { Did } from "../../domains/identity/index.ts";
import { activeLabels, createOzoneCheck } from "./index.ts";

const MOD = "did:plc:moderation00000000000000";
const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const RECORD = `at://${OWNER}/sh.unset.embed.image/3jzfcijpj2z2a`;
const NOW = new Date("2026-12-02T12:00:00.000Z");
const label = (val: string, extra: Record<string, unknown> = {}) => ({
  src: MOD,
  uri: RECORD,
  val,
  cts: "2026-12-02T10:00:00.000Z",
  ...extra,
});

describe("activeLabels", () => {
  test("the latest label per subject and value counts; a negation or an expiry ends it", () => {
    const body = {
      labels: [
        label("!takedown"),
        label("!takedown", { neg: true, cts: "2026-12-02T11:00:00.000Z" }),
        label("porn", { exp: "2026-12-02T11:30:00.000Z" }),
        label("nudity"),
        label("!hide", { src: "did:plc:someoneelse0000000000000" }),
      ],
    };
    expect(activeLabels(body, MOD, NOW)).toEqual(new Set(["nudity"]));
  });

  test("an answer out of contract, or one that may be cut short, is no answer", () => {
    expect(activeLabels({}, MOD, NOW)).toBeNull();
    expect(activeLabels({ labels: [{ val: "porn" }] }, MOD, NOW)).toBeNull();
    expect(activeLabels({ labels: Array.from({ length: 250 }, () => label("x")) }, MOD, NOW)).toBeNull();
  });
});

describe("createOzoneCheck", () => {
  const answer = (body: unknown, status = 200) => {
    const asked: string[] = [];
    const fetch = (async (url: string) => {
      asked.push(url);
      return Response.json(body, { status });
    }) as never;
    return { asked, check: createOzoneCheck({ origin: "http://ozone:3000", source: MOD, fetch, now: () => NOW }) };
  };

  test("asks about the account and the record, from our moderation service only", async () => {
    const { asked, check } = answer({ labels: [] });
    expect(await check(OWNER, new Uint8Array(), RECORD)).toBe("clear");
    const url = new URL(asked[0] ?? "");
    expect(url.pathname).toBe("/xrpc/com.atproto.label.queryLabels");
    expect(url.searchParams.getAll("uriPatterns")).toEqual([OWNER, RECORD]);
    expect(url.searchParams.get("sources")).toBe(MOD);
  });

  test("a blocking label refuses; another label does not", async () => {
    expect(await answer({ labels: [label("!takedown")] }).check(OWNER, new Uint8Array(), RECORD)).toBe("refused");
    expect(await answer({ labels: [label("graphic-media")] }).check(OWNER, new Uint8Array())).toBe("refused");
    expect(await answer({ labels: [label("spoiler")] }).check(OWNER, new Uint8Array())).toBe("clear");
  });

  test("fails closed when Ozone does not answer in contract", async () => {
    expect(await answer({ labels: [] }, 502).check(OWNER, new Uint8Array())).toBe("unavailable");
    expect(await answer({ nope: 1 }).check(OWNER, new Uint8Array())).toBe("unavailable");
    const down = createOzoneCheck({
      origin: "http://ozone:3000",
      source: MOD,
      fetch: (() => Promise.reject(new Error("down"))) as never,
    });
    expect(await down(OWNER, new Uint8Array())).toBe("unavailable");
  });
});
