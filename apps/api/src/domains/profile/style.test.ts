import { describe, expect, test } from "bun:test";
import type { Did } from "../identity/index.ts";
import type { RecordStore } from "./store.ts";
import { ACCENTS, createStyles, DEFAULT_STYLE, readStyle, TYPOGRAPHIES, withStyle } from "./style.ts";

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as Did;
const NOW = "2026-12-09T00:00:00.000Z";

describe("readStyle", () => {
  test("the lists are the lexicon's known values", async () => {
    const lexicon = (await Bun.file(
      new URL("../../../../../packages/lexicons/lexicons/sh/unset/actor/style.json", import.meta.url),
    ).json()) as { defs: { main: { record: { properties: Record<string, { knownValues?: string[] }> } } } };
    const fields = lexicon.defs.main.record.properties;
    expect(fields.accent?.knownValues).toEqual([...ACCENTS]);
    expect(fields.typography?.knownValues).toEqual([...TYPOGRAPHIES]);
  });

  test("no record reads as the default look", () => {
    expect(readStyle(null)).toEqual({ accent: "default", typography: "default" });
  });

  test("a missing field reads as default", () => {
    expect(readStyle({ accent: "rose" })).toEqual({ accent: "rose", typography: "default" });
  });

  test("a value this version does not know reads as default", () => {
    expect(readStyle({ accent: "teal", typography: 5 })).toEqual(DEFAULT_STYLE);
  });
});

describe("withStyle", () => {
  test("applies the edit and keeps what another app stored", () => {
    expect(withStyle({ accent: "blue" }, { typography: "teal-serif", theme: "x" }, NOW)).toEqual({
      $type: "sh.unset.actor.style",
      accent: "blue",
      typography: "teal-serif",
      theme: "x",
      createdAt: NOW,
    });
  });

  test("keeps the first choice's date and drops a field that breaks the lexicon", () => {
    const first = "2026-01-01T00:00:00.000Z";
    expect(withStyle({ typography: "mono" }, { createdAt: first, accent: 7 }, NOW)).toEqual({
      $type: "sh.unset.actor.style",
      typography: "mono",
      createdAt: first,
    });
  });
});

type Failure = "conflict" | "scope_missing" | "pds_unreachable" | "session_ended";

/** A repo holding one look, whose version changes with every write. */
function repo(record: unknown, failure?: Failure) {
  const held = { record, cid: record === null ? null : ("cid-0" as string | null), writes: 0 };
  const records: RecordStore<Readonly<Record<string, unknown>>, "conflict" | "stored"> = {
    load: async () =>
      failure === undefined || failure === "conflict"
        ? { ok: true, value: held.record, cid: held.cid }
        : { ok: false, failure },
    save: async (_did, build) => {
      if (failure !== undefined) return { ok: false, failure };
      const built = build(held.record, held.cid);
      if (!built.ok) return built;
      held.record = built.record;
      held.writes += 1;
      held.cid = `cid-${held.writes}`;
      return { ok: true, cid: held.cid };
    },
  };
  return { held, styles: createStyles(records, () => NOW) };
}

describe("createStyles", () => {
  test("get reads the stored look and its version, which is empty before there is a record", async () => {
    expect(await repo({ accent: "green" }).styles.get(DID)).toEqual({
      ok: true,
      style: { accent: "green", typography: "default", cid: "cid-0" },
    });
    expect(await repo(null).styles.get(DID)).toEqual({ ok: true, style: { ...DEFAULT_STYLE, cid: "" } });
  });

  test("a stored look that comes without its version cannot be edited, so it is not answered as one", async () => {
    const { held, styles } = repo({ accent: "green" });
    held.cid = null;
    expect(await styles.get(DID)).toEqual({ ok: false, reason: "pds_unreachable" });
    expect(await styles.edit(DID, { accent: "green" }, "")).toEqual({ ok: false, reason: "conflict" });
  });

  test("edit writes the patched record and answers the saved look with the version to edit next", async () => {
    const { held, styles } = repo({ accent: "green" });
    const saved = { accent: "green", typography: "classic", cid: "cid-1" } as const;
    expect(await styles.edit(DID, { typography: "classic" }, "cid-0")).toEqual({ ok: true, style: saved });
    expect(held.record).toEqual({
      $type: "sh.unset.actor.style",
      accent: "green",
      typography: "classic",
      createdAt: NOW,
    });
    expect(await styles.edit(DID, { accent: "blue" }, saved.cid)).toMatchObject({ ok: true, style: { cid: "cid-2" } });
  });

  test("the later of two edits chosen over one look is a conflict and writes nothing", async () => {
    for (const first of [null, { accent: "green" }]) {
      const { held, styles } = repo(first);
      const opened = await styles.get(DID);
      if (!opened.ok) throw new Error(opened.reason);
      expect(await styles.edit(DID, { accent: "blue" }, opened.style.cid)).toMatchObject({ ok: true });
      for (const later of [{ accent: "rose" }, { typography: "mono" }] as const)
        expect(await styles.edit(DID, later, opened.style.cid)).toEqual({ ok: false, reason: "conflict" });
      expect(held).toMatchObject({ record: { accent: "blue" }, writes: 1 });
      expect(held.record).not.toHaveProperty("typography");
    }
  });

  test("a choice the look already holds, as when a save's answer was lost, is no conflict and no write", async () => {
    const { held, styles } = repo({ accent: "green" });
    await styles.edit(DID, { accent: "blue" }, "cid-0");
    expect(await styles.edit(DID, { accent: "blue" }, "cid-0")).toEqual({
      ok: true,
      style: { accent: "blue", typography: "default", cid: "cid-1" },
    });
    expect(held.writes).toBe(1);
  });

  test("a lost race, a missing scope and an unreachable PDS keep their reason", async () => {
    for (const failure of ["conflict", "scope_missing", "pds_unreachable", "session_ended"] as const)
      expect(await repo(null, failure).styles.edit(DID, { accent: "blue" }, "")).toEqual({
        ok: false,
        reason: failure,
      });
  });
});
