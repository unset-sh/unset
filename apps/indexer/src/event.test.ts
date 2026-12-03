import { describe, expect, test } from "bun:test";
import { parseEvent } from "./event.ts";

const DID = "did:plc:6yr5pi7d3q3ttn36dyswl4zp";
const CID = "bafyreifrkdbnkvfjujntdaeigolnrjj3srrs53tfixjhmacclps72qlov4";
const record = (fields: Record<string, unknown>) =>
  JSON.stringify({
    id: 7,
    type: "record",
    record: {
      live: true,
      did: DID,
      rev: "3n3pfgfshrz2d",
      collection: "sh.unset.card",
      rkey: "3n3nteahpxc2o",
      ...fields,
    },
  });

describe("a Tap message", () => {
  test("a create carries its record, CID and revision", () => {
    const parsed = parseEvent(record({ action: "create", cid: CID, record: { $type: "sh.unset.card", text: "hi" } }));
    expect(parsed).toEqual({
      ok: true,
      event: {
        id: 7,
        type: "record",
        did: DID,
        collection: "sh.unset.card",
        rkey: "3n3nteahpxc2o",
        rev: "3n3pfgfshrz2d",
        write: { action: "create", cid: CID, value: { $type: "sh.unset.card", text: "hi" } },
      },
    });
  });

  test("a delete needs no record", () => {
    expect(parseEvent(record({ action: "delete" }))).toMatchObject({
      ok: true,
      event: { write: { action: "delete" } },
    });
  });

  test("an identity carries the handle and whether the account is served", () => {
    const raw = JSON.stringify({
      id: 8,
      type: "identity",
      identity: { did: DID, handle: "tester-01.pds.local.unset.sh", is_active: false, status: "takendown" },
    });
    expect(parseEvent(raw)).toEqual({
      ok: true,
      event: {
        id: 8,
        type: "identity",
        did: DID,
        handle: "tester-01.pds.local.unset.sh",
        active: false,
        status: "takendown",
      },
    });
  });

  test("a record of another app, or whose $type is not its collection, is refused but can still be acked", () => {
    expect(parseEvent(record({ collection: "app.bsky.feed.post", action: "create", cid: CID, record: {} }))).toEqual({
      ok: false,
      id: 7,
      reason: "bad_record",
    });
    expect(parseEvent(record({ action: "create", cid: CID, record: { $type: "sh.unset.actor.page" } }))).toEqual({
      ok: false,
      id: 7,
      reason: "type_mismatch",
    });
  });

  test("a message without an id cannot be acked", () => {
    expect(parseEvent("{")).toEqual({ ok: false, reason: "not_json" });
    expect(parseEvent(JSON.stringify({ type: "record" }))).toEqual({ ok: false, reason: "no_id" });
  });
});
