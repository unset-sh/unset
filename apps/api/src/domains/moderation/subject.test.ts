import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import { reportedAccount } from "./report.ts";
import { reportTarget } from "./subject.ts";

const OWNER = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const CARD = `at://${OWNER}/sh.unset.card/3jzfcijpj2z2a`;

describe("reportTarget", () => {
  test("a DID is its account", async () => {
    expect(await reportTarget(OWNER, async () => "unused")).toEqual({
      subject: { kind: "account", did: OWNER },
    });
  });

  test("a public record is reported at the version its PDS holds now", async () => {
    const asked: string[] = [];
    const target = await reportTarget(CARD, async (did, collection, rkey) => {
      asked.push(`${did} ${collection} ${rkey}`);
      return "bafyreicid";
    });
    expect(asked).toEqual([`${OWNER} sh.unset.card 3jzfcijpj2z2a`]);
    expect(target).toEqual({
      subject: { kind: "record", uri: CARD, cid: "bafyreicid" },
    });
  });

  test("a record with no public version, private or unreadable, is reported as its account, naming it", async () => {
    expect(await reportTarget(CARD, async () => undefined)).toEqual({
      subject: { kind: "account", did: OWNER },
      note: `Reported item: ${CARD} (not public, or its PDS did not answer)`,
    });
  });

  test("anything else is no target", async () => {
    for (const raw of [
      "",
      "did:plc:short",
      `at://${OWNER}`,
      `at://${OWNER}/sh.unset.card`,
      `${CARD}?x=1`,
      `${CARD}/x`,
    ]) {
      expect(await reportTarget(raw, async () => "cid")).toBeUndefined();
    }
  });
});

describe("reportedAccount", () => {
  test("a record report is against its owner", () => {
    expect(reportedAccount({ kind: "record", uri: CARD, cid: "bafyreicid" })).toBe(OWNER);
    expect(reportedAccount({ kind: "account", did: OWNER })).toBe(OWNER);
  });
});
