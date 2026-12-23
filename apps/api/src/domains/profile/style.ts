// The member's chosen look: sh.unset.actor.style/self, public in their repo (packages/lexicons/lexicons/sh/unset/actor/style.json). Read
// leniently, so no record, no field or a value this version does not know is the default look.
import { sh } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import { readLeniently } from "./lenient-record.ts";
import type { PublicRecordRead } from "../page/public-page.ts";
import type { RecordStore, StoreFailure } from "./store.ts";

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

/** The caller's own look with its version: the record's CID, empty while there is no record, as a card's is. */
export type OwnStyle = MemberStyle & { readonly cid: string };

/**
 * The caller's look, read from and written to their own repo with a compare-and-swap on the CID read. An edit names the
 * version it was chosen over, so one made on a page opened before another change is a conflict, not a silent overwrite.
 */
export function createStyles(
  store: RecordStore<Readonly<Record<string, unknown>>, "conflict" | "stored">,
  now: () => string,
) {
  return {
    async get(did: Did): Promise<{ ok: true; style: OwnStyle } | { ok: false; reason: StoreFailure }> {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false, reason: loaded.failure };
      const cid = versionOf(loaded.value, loaded.cid);
      // Without its version no edit of it could be told from an old one.
      return cid === null
        ? { ok: false, reason: "pds_unreachable" }
        : { ok: true, style: { ...readStyle(loaded.value), cid } };
    },
    async edit(
      did: Did,
      edit: Partial<MemberStyle>,
      cid: string,
    ): Promise<{ ok: true; style: OwnStyle } | { ok: false; reason: StoreFailure | "conflict" }> {
      let style: OwnStyle = { ...DEFAULT_STYLE, cid };
      const saved = await store.save(did, (existing, stored) => {
        const version = versionOf(existing, stored);
        if (version !== cid) {
          // The look already holds the choice, as when a save's answer was lost and it is sent again.
          if (version === null || !holds(existing, edit)) return { ok: false, code: "conflict" };
          style = { ...readStyle(existing), cid: version };
          return { ok: false, code: "stored" };
        }
        const record = withStyle(edit, existing, now());
        style = { ...readStyle(record), cid };
        return { ok: true, record };
      });
      if (saved.ok) return { ok: true, style: { ...style, cid: saved.cid } };
      if ("failure" in saved) return { ok: false, reason: saved.failure };
      return saved.code === "stored" ? { ok: true, style } : { ok: false, reason: saved.code };
    },
  };
}

const holds = (record: unknown, edit: Partial<MemberStyle>) =>
  typeof record === "object" &&
  record !== null &&
  Object.entries(edit).every(([field, value]) => (record as Record<string, unknown>)[field] === value);

/** Null when a record came without its CID. */
const versionOf = (value: unknown, cid: string | null) => (value === null ? "" : cid);
