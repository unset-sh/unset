import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { openSealed, sealContext, sealTo } from "@unset-sh/seal";
import type { Did } from "../../shared/identity/index.ts";
import { createEvidenceKeeper, type EvidencePackage } from "./evidence.ts";
import { createPictureScreen, type MatchedUpload, parseHeldList, type Pdq } from "./safety.ts";

const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const LISTED = "f".repeat(16) + "0".repeat(48);
/** LISTED with its lowest `bits` bits flipped. */
const near = (bits: number) => LISTED.slice(0, 48) + (2 ** bits - 1).toString(16).padStart(16, "0");
const pdq = (hash: string, quality = 100): Pdq => ({ hash, quality });
const image = { webp: Uint8Array.of(1, 2, 3), width: 10, height: 20 };
const context = { at: new Date("2026-12-10T01:00:00Z"), address: "203.0.113.9", device: "Firefox on macOS" };

describe("parseHeldList", () => {
  const list = parseHeldList(`# test list\n${LISTED} c3p\n\n${"0".repeat(64)}\n`);

  test("matches_within_31_bits_and_names_the_list", () => {
    expect(list.size).toBe(2);
    expect(list.match(pdq(LISTED))).toEqual({ list: "c3p", hash: LISTED, distance: 0 });
    expect(list.match(pdq(near(31)))).toEqual({ list: "c3p", hash: LISTED, distance: 31 });
    expect(list.match(pdq(near(32)))).toBeUndefined();
    expect(parseHeldList(LISTED).match(pdq(LISTED))?.list).toBe("held");
  });

  test("a_low_quality_or_malformed_hash_matches_nothing", () => {
    expect(list.match(pdq(LISTED, 49))).toBeUndefined();
    expect(list.match(pdq(LISTED.toUpperCase()))).toBeUndefined();
    expect(list.match(pdq("abc"))).toBeUndefined();
  });

  test("a_damaged_line_refuses_the_whole_file", () => {
    for (const bad of [`${LISTED.slice(1)}`, `${LISTED} c3p extra`, `${LISTED} C3P!`, "not a hash"]) {
      expect(() => parseHeldList(`${LISTED}\n${bad}`)).toThrow(/line 2/);
    }
  });
});

describe("createPictureScreen", () => {
  const list = parseHeldList(LISTED);

  test("a_picture_off_the_list_is_clear_and_nothing_is_kept", async () => {
    const kept: MatchedUpload[] = [];
    const screen = createPictureScreen({ list, keep: (u) => Promise.resolve(String(kept.push(u))), flag: undefined });
    expect(await screen({ did, image, pdqs: [pdq(near(40))], context })).toBe("clear");
    expect(kept).toEqual([]);
  });

  test("a_match_is_refused_kept_and_flagged", async () => {
    const kept: MatchedUpload[] = [];
    const flagged: Did[] = [];
    const events: [boolean, boolean][] = [];
    const reported: string[] = [];
    const screen = createPictureScreen({
      list,
      keep: (u) => Promise.resolve(`package-${kept.push(u)}`),
      reported: async (id) => void reported.push(id),
      flag: (d) => Promise.resolve((flagged.push(d), "filed")),
      events: { matched: (k, f) => events.push([k, f]) },
    });
    expect(await screen({ did, image, pdqs: [pdq(near(3))], context })).toBe("refused");
    expect(kept.map((u) => u.match)).toEqual([{ list: "held", hash: LISTED, distance: 3 }]);
    expect(flagged).toEqual([did]);
    expect(reported).toEqual(["package-1"]);
    expect(events).toEqual([[true, true]]);
  });

  test("a_match_of_any_of_its_hashes_is_refused_and_the_nearest_is_kept", async () => {
    const kept: MatchedUpload[] = [];
    const screen = createPictureScreen({
      list,
      keep: (u) => Promise.resolve(`package-${kept.push(u)}`),
      flag: undefined,
    });
    const pdqs = [pdq(LISTED, 0), pdq(near(9)), pdq(near(2))];
    expect(await screen({ did, image, pdqs, context })).toBe("refused");
    expect(kept).toEqual([
      { did, image, context, pdq: pdq(near(2)), match: { list: "held", hash: LISTED, distance: 2 } },
    ]);
  });

  test.each(["unavailable", "refused"])("a_match_whose_report_is_%s_stays_unreported", async (answer) => {
    const reported: string[] = [];
    const screen = createPictureScreen({
      list,
      keep: () => Promise.resolve("package"),
      flag: () => Promise.resolve(answer),
      reported: async (id) => void reported.push(id),
    });
    expect(await screen({ did, image, pdqs: [pdq(LISTED)], context })).toBe("refused");
    expect(reported).toEqual([]);
  });

  test("a_match_stays_refused_when_keeping_or_flagging_fails", async () => {
    const events: [boolean, boolean][] = [];
    const screen = createPictureScreen({
      list,
      keep: () => Promise.reject(new Error("down")),
      flag: () => Promise.resolve("unavailable"),
      events: { matched: (k, f) => events.push([k, f]) },
    });
    expect(await screen({ did, image, pdqs: [pdq(LISTED)], context })).toBe("refused");
    expect(events).toEqual([[false, false]]);
  });
});

describe("createEvidenceKeeper", () => {
  test("the_package_opens_only_with_the_offline_key_and_matches_its_manifest", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("x25519");
    const stored: EvidencePackage[] = [];
    const keep = createEvidenceKeeper({
      seal: (id, bytes) => sealTo(publicKey, bytes, sealContext("evidence.package.sealed", id)),
      store: (evidence) => Promise.resolve(void stored.push(evidence)),
      handleOf: () => Promise.resolve("someone.example"),
      now: () => new Date("2026-12-10T01:00:01Z"),
      newId: () => "11111111-1111-4111-8111-111111111111",
    });
    await keep({ did, image, pdq: pdq(LISTED), match: { list: "c3p", hash: LISTED, distance: 0 }, context });
    const [evidence] = stored;
    if (evidence === undefined) throw new Error("nothing stored");
    expect(evidence.sealed.startsWith("b1.")).toBe(true);
    expect(evidence.sealed).not.toContain("203.0.113.9");
    const opened = JSON.parse(
      new TextDecoder().decode(
        openSealed(privateKey, evidence.sealed, sealContext("evidence.package.sealed", evidence.id)),
      ),
    ) as { items: Record<string, string>; hashes: Record<string, string> };
    expect(JSON.parse(opened.items.account ?? "")).toEqual({ did, handle: "someone.example" });
    expect(JSON.parse(opened.items.upload ?? "")).toEqual({
      at: "2026-12-10T01:00:00.000Z",
      address: "203.0.113.9",
      device: "Firefox on macOS",
    });
    expect(Buffer.from(opened.items.picture ?? "", "base64")).toEqual(Buffer.from(image.webp));
    expect(evidence.manifest).toMatchObject({
      v: 1,
      id: "11111111-1111-4111-8111-111111111111",
      kind: "picture_match",
      sealedAt: "2026-12-10T01:00:01.000Z",
      items: opened.hashes,
    });
    expect(evidence.manifest.sealed).toBe(new Bun.CryptoHasher("sha256").update(evidence.sealed).digest("hex"));
    expect(Object.keys(evidence.manifest.items).sort()).toEqual(["account", "match", "picture", "upload"]);
  });
});
