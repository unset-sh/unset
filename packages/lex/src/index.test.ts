// What the server relies on: the generated sh.unset.actor.profile validator, fed a record as the PDS returns it (JSON).
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { blobCid, bytesMatchCid, fromJson, recordCid, recordSchema, sh } from "./index.ts";

const profile = sh.unset.actor.profile;
const CID = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";

test("a JSON record with a blob avatar is valid once read as lexicon data", () => {
  const avatar = { $type: "blob", ref: { $link: CID }, mimeType: "image/png", size: 10 };
  const record = { $type: profile.$nsid, displayName: "Alice", avatar };
  expect(profile.$safeParse(fromJson(record)).success).toBe(true);
  expect(profile.$safeParse(record).success).toBe(false);
});

test("a field the lexicon does not define is kept, as the specification asks", () => {
  const result = profile.$safeParse({ $type: profile.$nsid, pronouns: "they/them" });
  expect(result).toMatchObject({ success: true, value: { pronouns: "they/them" } });
});

test("limits count graphemes and UTF-8 bytes", () => {
  const name = (displayName: string) => profile.$safeParse({ $type: profile.$nsid, displayName }).success;
  expect(name("a".repeat(64))).toBe(true);
  expect(name("a".repeat(65))).toBe(false);
  expect(name("👨‍👩‍👧".repeat(40))).toBe(false);
});

describe("recordCid", () => {
  const record = (link: string) => ({
    $type: "sh.unset.embed.image",
    image: { $type: "blob", ref: { $link: link }, mimeType: "image/webp", size: 3 },
    aspectRatio: { width: 640, height: 480 },
    createdAt: "2026-12-01T12:00:00.000Z",
  });
  const FILE = "bafkreibme22gw2h7y2h7tg2fhqotaqjucnbc24deqo72b6mkl2egezxhvy";
  const OTHER_FILE = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";

  test("is_a_dag_cbor_sha256_cid_that_ignores_key_order", async () => {
    const cid = await recordCid(record(FILE));
    expect(cid).toStartWith("bafyrei");
    const { createdAt, aspectRatio, ...rest } = record(FILE);
    expect(await recordCid({ createdAt, aspectRatio, ...rest })).toBe(cid);
  });

  test("matches_the_atproto_interop_fixture_with_a_link_bytes_and_a_blob", async () => {
    // The second entry of the atproto interop data-model fixtures.
    const json = {
      a: { $link: "bafyreidfayvfuwqa7qlnopdjiqrxzs6blmoeu4rujcjtnci5beludirz2a" },
      b: { $bytes: "nFERjvLLiw9qm45JrqH9QTzyC2Lu1Xb4ne6+sBrCzI0" },
      c: {
        $type: "blob",
        ref: { $link: "bafkreiccldh766hwcnuxnf2wh6jgzepf2nlu2lvcllt63eww5p6chi4ity" },
        mimeType: "image/jpeg",
        size: 10000,
      },
    };
    expect(await recordCid(json)).toBe("bafyreihldkhcwijkde7gx4rpkkuw7pl6lbyu5gieunyc7ihactn5bkd2nm");
  });

  test("reads_the_file_as_a_link_so_another_file_is_another_cid", async () => {
    expect(await recordCid(record(FILE))).not.toBe(await recordCid(record(OTHER_FILE)));
  });
});

describe("bytesMatchCid", () => {
  const bytes = new TextEncoder().encode("hello world");
  // The raw sha256 CID of "hello world".
  const HELLO = "bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e";

  test("matches_the_bytes_a_raw_sha256_cid_names", async () => {
    expect(await bytesMatchCid(HELLO, bytes)).toBe(true);
  });

  test("refuses_other_bytes_and_a_string_that_is_not_a_cid", async () => {
    expect(await bytesMatchCid(HELLO, new TextEncoder().encode("hello world!"))).toBe(false);
    expect(await bytesMatchCid("not-a-cid", bytes)).toBe(false);
  });

  test("reads_the_cid_of_a_validated_blob", () => {
    const record = sh.unset.embed.image.$parse(
      fromJson({
        $type: "sh.unset.embed.image",
        image: { $type: "blob", ref: { $link: HELLO }, mimeType: "image/webp", size: 11 },
        aspectRatio: { width: 1, height: 1 },
        createdAt: "2026-12-01T12:00:00.000Z",
      }),
    );
    expect(blobCid(record.image)).toBe(HELLO);
  });
});

describe("sh.unset.chat.keyBackup", () => {
  const backup = sh.unset.chat.keyBackup;
  const record = (blob: Record<string, unknown>, version = 1, extra: Record<string, unknown> = {}) =>
    fromJson({ $type: backup.$nsid, backup: blob, version, createdAt: "2026-12-03T12:00:00.000Z", ...extra });
  const file = (mimeType: string, size: number) => ({ $type: "blob", ref: { $link: CID }, mimeType, size });

  test("takes an encrypted file up to a stock PDS's 5 MiB upload limit", () => {
    expect(backup.$safeParse(record(file("application/json", 5_242_880))).success).toBe(true);
    expect(backup.$safeParse(record(file("application/json", 5_242_881))).success).toBe(false);
  });

  test("may say how many keys the file holds, never fewer than none", () => {
    const counted = (keyCount: number) => record(file("application/json", 10), 1, { keyCount });
    expect(backup.$safeParse(counted(12)).success).toBe(true);
    expect(backup.$safeParse(counted(-1)).success).toBe(false);
  });

  test("refuses another file type and a format it does not know", () => {
    expect(backup.$safeParse(record(file("image/webp", 10))).success).toBe(false);
    expect(backup.$safeParse(record(file("application/json", 10), 2)).success).toBe(false);
  });
});

test("recordSchema finds every sh.unset record lexicon by its NSID, and nothing that is not a record", async () => {
  const lexicons = join(import.meta.dirname, "../../../lexicons/sh/unset");
  const documents = readdirSync(lexicons, { recursive: true, encoding: "utf8" }).filter((path) =>
    path.endsWith(".json"),
  );
  const records: string[] = [];
  for (const path of documents) {
    const document = (await Bun.file(join(lexicons, path)).json()) as {
      id: string;
      defs?: { main?: { type?: string } };
    };
    if (document.defs?.main?.type === "record") records.push(document.id);
  }
  expect(records.length).toBeGreaterThan(10);
  for (const nsid of records) expect(recordSchema(nsid)?.$nsid).toBe(nsid);
  expect(recordSchema("sh.unset.actor")).toBeUndefined();
  expect(recordSchema("sh.unset.actor.page#cardRef")).toBeUndefined();
  expect(recordSchema("sh.unset.unknown")).toBeUndefined();
});
