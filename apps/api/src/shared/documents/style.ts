// The member's chosen look: the `style` of their main page (sh.unset.actor.page/self), else the earlier record of its own
// (sh.unset.actor.style/self). Both are public in their repo (decision 0032). Read leniently, so no look, no field or a
// value this version does not know is the default look.
import { recordCid, sh } from "@unset-sh/lexicons";
import type { Did } from "../identity/index.ts";
import { readLeniently } from "../records/lenient-record.ts";
import type { PublicRecordRead } from "./public-page.ts";
import type { StoreFailure } from "../store-failure.ts";
import type { CardRepo } from "./card-repo.ts";
import { createVersionedRecord, type RecordStore, sameFields } from "./record-store.ts";
import type { DocumentWrite } from "./page-commit.ts";
import { MAIN_PAGE, PAGE_COLLECTION } from "./visibility.ts";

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

type StoredLook = Readonly<Record<string, unknown>>;

/** The look the main page's record carries; undefined when it carries none, or something that is no look at all. */
function lookIn(page: unknown): StoredLook | undefined {
  const look = typeof page === "object" && page !== null ? (page as { style?: unknown }).style : undefined;
  return typeof look === "object" && look !== null && !Array.isArray(look) ? (look as StoredLook) : undefined;
}

/**
 * The look a page shows, from a public read of the page's record and of the earlier one: the page's own wins. Any
 * failure is the default look, never a failed page, and never the earlier look where the page's could not be read.
 */
export async function publicStyle(
  read: (collection: string, rkey: string) => Promise<PublicRecordRead>,
): Promise<MemberStyle> {
  try {
    const [page, earlier] = await Promise.all([read(PAGE_COLLECTION, MAIN_PAGE), read(STYLE_COLLECTION, STYLE_KEY)]);
    if (!page.ok && page.reason !== "not_found") return DEFAULT_STYLE;
    const look = page.ok ? lookIn(page.value) : undefined;
    return readStyle(look ?? (earlier.ok ? earlier.value : null));
  } catch {
    return DEFAULT_STYLE;
  }
}

/** The earlier record to write over `existing`: the edit applied, every other field kept unless it breaks the lexicon. */
export function withStyle(edit: Partial<MemberStyle>, existing: unknown, now: string): Record<string, unknown> {
  const kept: Record<string, unknown> = readLeniently(lexicon, STYLE_COLLECTION, existing) ?? {};
  return { ...kept, ...edit, $type: STYLE_COLLECTION, createdAt: kept.createdAt ?? now };
}

/** The look to put in the page: the edit over `existing`, whose other fields are kept unless they break the lexicon. */
function lookWith(edit: Partial<MemberStyle>, existing: unknown): StoredLook {
  const { $type: _type, createdAt: _createdAt, ...kept } = withStyle({}, existing, "");
  return { ...kept, ...edit };
}

/** The caller's own look with its version: an edit names the version it was chosen over. */
export type OwnStyle = MemberStyle & { readonly cid: string };

/** Another app may write to the repo at any moment, about anything; a save then starts again from what is there. */
const TRIES = 3;

/**
 * The caller's look, read from their main page's record, or from the earlier one while the page carries none. A save puts
 * it in the page and deletes the earlier record in the same commit, or it would show again once the page is deleted. The
 * caller holds the page's lease for an edit.
 */
export function createStyles(
  repo: Pick<CardRepo, "latestCommit" | "loadPage" | "applyWrites">,
  store: RecordStore<StoredLook>,
  now: () => string,
) {
  const earlier = createVersionedRecord(store);

  /** The member's page, and the look it carries with the look's own CID. */
  async function readPage(did: Did) {
    const page = await repo.loadPage(did);
    if (!page.ok) return { ok: false as const, reason: page.failure };
    const look = lookIn(page.value);
    return {
      ok: true as const,
      page: page.value as StoredLook | null,
      look: look === undefined ? undefined : { value: look, cid: await recordCid(look) },
    };
  }

  /** The look the member has now: the page's, else the earlier record's. */
  async function lookOf(
    did: Did,
    { look }: { readonly look: { readonly value: unknown; readonly cid: string } | undefined },
  ) {
    if (look !== undefined) return { ok: true as const, ...look };
    const loaded = await earlier.load(did);
    return loaded.ok
      ? { ok: true as const, value: loaded.value, cid: loaded.cid }
      : { ok: false as const, reason: loaded.failure };
  }

  return {
    async get(did: Did): Promise<{ ok: true; style: OwnStyle } | { ok: false; reason: StoreFailure }> {
      const read = await readPage(did);
      if (!read.ok) return read;
      const look = await lookOf(did, read);
      return look.ok ? { ok: true, style: { ...readStyle(look.value), cid: look.cid } } : look;
    },
    async edit(
      did: Did,
      edit: Partial<MemberStyle>,
      cid: string,
    ): Promise<{ ok: true; style: OwnStyle } | { ok: false; reason: StoreFailure | "conflict" }> {
      const fields = Object.keys(edit);
      // A grant from before the look had a permission of its own may write the page and not delete that record.
      let mayDelete = true;
      for (let tries = 0; tries < TRIES; tries += 1) {
        // The head first, so a write swapped on it fails if the page changed since.
        const head = await repo.latestCommit(did);
        if (!head.ok) return { ok: false, reason: head.failure };
        const read = await readPage(did);
        if (!read.ok) return read;
        // A look alone makes no page: until the member has one it stays in the earlier record.
        if (read.page === null) {
          const saved = await earlier.save(did, { cid, fields }, (existing) => withStyle(edit, existing, now()));
          if (!saved.ok) return { ok: false, reason: saved.failure };
          return { ok: true, style: { ...readStyle(saved.value), cid: saved.cid } };
        }
        const before = await earlier.load(did);
        if (read.look === undefined && !before.ok) return { ok: false, reason: before.failure };
        const stored = read.look ?? (before.ok ? before : { value: null, cid: "" });
        const look = lookWith(edit, stored.value);
        if (stored.cid !== cid) {
          // The look already holds the choice, as when a save's answer was lost and it is sent again.
          if (!sameFields(stored.value, look, fields)) return { ok: false, reason: "conflict" };
          return { ok: true, style: { ...readStyle(stored.value), cid: stored.cid } };
        }
        // The rest of the page, its level and cards most of all, goes back as it was read, and is not judged.
        const record = { ...read.page, $type: PAGE_COLLECTION, style: look };
        const writes: DocumentWrite[] = [{ op: "update", collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record }];
        const deletes = mayDelete && before.ok && before.value !== null;
        if (deletes) writes.push({ op: "delete", collection: STYLE_COLLECTION, rkey: STYLE_KEY });
        const written = await repo.applyWrites(did, writes, head.cid);
        if (written.ok) return { ok: true, style: { ...readStyle(look), cid: await recordCid(look) } };
        if (written.failure === "unconfirmed") return { ok: false, reason: "pds_unreachable" };
        if (written.failure === "scope_missing" && deletes) {
          mayDelete = false;
          continue;
        }
        if (written.failure !== "conflict") return { ok: false, reason: written.failure };
      }
      // The look is still the one it was chosen over, so the same save may be sent again.
      return { ok: false, reason: "pds_unreachable" };
    },
  };
}
