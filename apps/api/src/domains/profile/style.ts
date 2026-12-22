// The member's chosen look: sh.unset.actor.style/self, public in their repo (packages/lexicons/lexicons/sh/unset/actor/style.json). Read
// leniently, so no record, no field or a value this version does not know is the default look.
import { sh } from "@unset-sh/lexicons";
import { unreachable } from "../../shared/unreachable.ts";
import type { Did } from "../identity/index.ts";
import { readLeniently } from "../../shared/records/lenient-record.ts";
import type { PublicRecordRead } from "../page/public-page.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import type { RecordStore } from "./store.ts";

const lexicon = sh.unset.actor.style;
export const STYLE_COLLECTION = lexicon.$nsid;
export const STYLE_KEY = "self";

/** The lexicon's knownValues, which the generated schema keeps as types only; style.test.ts holds them equal. */
export const ACCENTS = ["default", "blue", "violet", "rose", "orange", "green"] as const;
export const TYPOGRAPHIES = ["default", "editorial", "classic", "mono", "system"] as const;

export type MemberStyle = {
  readonly accent: (typeof ACCENTS)[number];
  readonly typography: (typeof TYPOGRAPHIES)[number];
};
export const DEFAULT_STYLE: MemberStyle = { accent: "default", typography: "default" };

const oneOf = <T extends string>(value: unknown, known: readonly T[]): T | undefined =>
  typeof value === "string" && (known as readonly string[]).includes(value) ? (value as T) : undefined;

/** The look a stored record (or null, for none) gives. */
export function readStyle(stored: unknown): MemberStyle {
  const record = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  return {
    accent: oneOf(record.accent, ACCENTS) ?? DEFAULT_STYLE.accent,
    typography: oneOf(record.typography, TYPOGRAPHIES) ?? DEFAULT_STYLE.typography,
  };
}

/** The look a page shows, from a public read of the record: any failure is the default look, never a failed page. */
export async function publicStyle(
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): Promise<MemberStyle> {
  try {
    const stored = await read(STYLE_COLLECTION, STYLE_KEY);
    return stored.ok ? readStyle(stored.value) : DEFAULT_STYLE;
  } catch {
    return DEFAULT_STYLE;
  }
}

/** The record to write over `existing`: the edit applied, every other field kept unless it breaks the lexicon. */
export function withStyle(edit: Partial<MemberStyle>, existing: unknown, now: string): Record<string, unknown> {
  const kept: Record<string, unknown> = readLeniently(lexicon, STYLE_COLLECTION, existing) ?? {};
  return { ...kept, ...edit, $type: STYLE_COLLECTION, createdAt: kept.createdAt ?? now };
}

/** The caller's look, read from and written to their own repo with a compare-and-swap on the CID read. */
export function createStyles(store: RecordStore<Readonly<Record<string, unknown>>, never>, now: () => string) {
  return {
    async get(did: Did): Promise<{ ok: true; style: MemberStyle } | { ok: false; reason: StoreFailure }> {
      const loaded = await store.load(did);
      return loaded.ok ? { ok: true, style: readStyle(loaded.value) } : { ok: false, reason: loaded.failure };
    },
    async edit(
      did: Did,
      edit: Partial<MemberStyle>,
    ): Promise<{ ok: true; style: MemberStyle } | { ok: false; reason: StoreFailure | "conflict" }> {
      let written: Record<string, unknown> = {};
      const saved = await store.save(did, (existing) => {
        written = withStyle(edit, existing, now());
        return { ok: true, record: written };
      });
      if (saved.ok) return { ok: true, style: readStyle(written) };
      return "failure" in saved ? { ok: false, reason: saved.failure } : unreachable(saved.code);
    },
  };
}
