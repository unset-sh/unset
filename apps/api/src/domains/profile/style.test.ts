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

function store(stored: unknown, failure?: "conflict" | "scope_missing" | "pds_unreachable" | "session_ended") {
  const written: unknown[] = [];
  const records: RecordStore<Readonly<Record<string, unknown>>, never> = {
    load: async () =>
      failure === undefined || failure === "conflict" ? { ok: true, value: stored } : { ok: false, failure },
    save: async (_did, build) => {
      if (failure !== undefined) return { ok: false, failure };
      const built = build(stored);
      if (built.ok) written.push(built.record);
      return { ok: true };
    },
  };
  return { records, written };
}

describe("createStyles", () => {
  test("get reads the stored look", async () => {
    const styles = createStyles(store({ accent: "green" }).records, () => NOW);
    expect(await styles.get(DID)).toEqual({ ok: true, style: { accent: "green", typography: "default" } });
  });

  test("edit writes the patched record and answers the saved look", async () => {
    const { records, written } = store({ accent: "green" });
    const styles = createStyles(records, () => NOW);
    expect(await styles.edit(DID, { typography: "classic" })).toEqual({
      ok: true,
      style: { accent: "green", typography: "classic" },
    });
    expect(written).toEqual([
      { $type: "sh.unset.actor.style", accent: "green", typography: "classic", createdAt: NOW },
    ]);
  });

  test("a lost race, a missing scope and an unreachable PDS keep their reason", async () => {
    for (const failure of ["conflict", "scope_missing", "pds_unreachable", "session_ended"] as const) {
      const styles = createStyles(store(null, failure).records, () => NOW);
      expect(await styles.edit(DID, { accent: "blue" })).toEqual({ ok: false, reason: failure });
    }
  });
});
