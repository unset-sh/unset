import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { CardRepo, ListedRecord } from "./card-repo.ts";
import { type NamedPicture, type OtherPictures, takeOwnPictures } from "./own-pictures.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const FILE = "bafkreibjfgx2gprinfvicegelk5kosd6y2frmqpqzwqkg7usac74l3t2v4";
const IMAGE = "sh.unset.embed.image";
const blob = { $type: "blob", ref: { $link: FILE }, mimeType: "image/webp", size: 4 };
const uri = `at://${DID}/${IMAGE}/a`;
const picture: ListedRecord = {
  rkey: "a",
  cid: CID,
  value: { $type: IMAGE, image: blob, aspectRatio: { width: 4, height: 3 }, createdAt: "2026-11-25T15:00:00.000Z" },
};

const listing = (records: readonly ListedRecord[]) => async () => ({ ok: true as const, records });
/** Takes `named` onto a card in a store holding `here`, with `there` in the other one. */
const take = (named: NamedPicture, here: readonly ListedRecord[], there?: Partial<OtherPictures>) =>
  takeOwnPictures(
    {
      listRecords: listing(here),
      uploadPicture: async () => ({ ok: true, file: blob }),
      recordCid: async () => CID,
    } as unknown as CardRepo,
    DID,
    [named],
    {
      listRecords: listing([picture]),
      read: async () => new Uint8Array(4),
      deleting: async () => false,
      ...there,
    },
  );
const none = { ok: true, refs: [], images: [] } as const;

describe("takeOwnPictures", () => {
  test("uses the record the store has, and otherwise makes the other store's again under its key", async () => {
    expect(await take({ uri }, [picture])).toEqual({ ok: true, refs: [{ uri, cid: CID }], images: [] });
    expect(await take({ uri, cid: CID }, [])).toMatchObject({
      refs: [{ uri, cid: CID }],
      images: [{ cid: CID, write: { op: "create", rkey: "a", record: picture.value } }],
    });
  });

  test("leaves out another version, one being deleted and one in neither store", async () => {
    expect(await take({ uri, cid: FILE }, [picture])).toEqual(none);
    expect(await take({ uri, cid: FILE }, [])).toEqual(none);
    expect(await take({ uri }, [picture], { deleting: async () => true })).toEqual(none);
    expect(await take({ uri }, [], { listRecords: listing([]) })).toEqual(none);
    const noSpace = async () => ({ ok: false, failure: "scope_missing" }) as const;
    expect(await take({ uri }, [], { listRecords: noSpace })).toEqual(none);
  });

  test("someone else's picture is not looked for", async () => {
    const theirs = `at://did:plc:bbbbbbbbbbbbbbbbbbbbbbbb/${IMAGE}/a`;
    const listRecords = () => Promise.reject(new Error("looked"));
    expect(await take({ uri: theirs }, [picture], { listRecords })).toEqual(none);
  });

  test("fails, so that the save can be tried again, when the file or the other store cannot be read now", async () => {
    const away = { ok: false, failure: "pds_unreachable" } as const;
    expect(await take({ uri }, [], { read: async () => undefined })).toEqual(away);
    expect(await take({ uri }, [], { listRecords: async () => away })).toEqual(away);
  });
});
