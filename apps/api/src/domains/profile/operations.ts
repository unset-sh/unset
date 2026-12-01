// The profile operations the internal API offers the signed-in member: read their profile, edit its display name
// and description (adding their generated avatar to a record without one), and choose who sees it. The record lives
// in the member's own repo, reached through the ProfileStore port (./store.ts); the handle is the one identity
// verified both ways, or none.
import type { AccessFacts } from "../access/index.ts";
import type { Did } from "../identity/index.ts";
import { type AvatarPorts, uploadGeneratedAvatar } from "./generated-avatar.ts";
import {
  type FieldRefusal,
  holdsGeneratedAvatar,
  type ProfileError,
  type ProfileField,
  type ProfileRecord,
  parseEdit,
  readField,
  withEdit,
  withGeneratedAvatar,
} from "./profile.ts";
import type { RecordStore, StoreFailure } from "./store.ts";
import {
  narrows,
  type PageError,
  type PageRecord,
  readVisibility,
  type Visibility,
  withVisibility,
} from "./visibility.ts";

export type { StoreFailure } from "./store.ts";

export type ProfileStore = RecordStore<ProfileRecord, ProfileError>;

export type Profile = {
  readonly did: Did;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
};

export type ReadFailure = StoreFailure;
export type WriteFailure = StoreFailure | ProfileError | "conflict";
/** A refused edit: a field it named, or why the record could not be read or written. */
export type EditRefusal = ({ readonly reason: "field_refused" } & FieldRefusal) | { readonly reason: WriteFailure };

export type ProfilesOptions = {
  readonly store: ProfileStore;
  /** The member's handle when it verifies against their DID document, else undefined. Never throws. */
  readonly handleOf: (did: Did) => Promise<string | undefined>;
  /** An ISO 8601 time, for a first profile's createdAt. */
  readonly now: () => string;
  /** Draws and uploads the member's generated avatar, for a record that has none yet. */
  readonly avatar: AvatarPorts;
};

export function createProfiles(options: ProfilesOptions) {
  const { store } = options;
  const profileOf = async (did: Did, value: unknown): Promise<Profile> => {
    const handle = await options.handleOf(did);
    const fields: { [F in ProfileField]?: string } = {};
    for (const field of ["displayName", "description"] as const) {
      const read = readField(field, value);
      if (read !== undefined) fields[field] = read;
    }
    return { did, ...(handle === undefined ? {} : { handle }), ...fields };
  };

  return {
    async get(did: Did): Promise<{ ok: true; profile: Profile } | { ok: false; reason: ReadFailure }> {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false, reason: loaded.failure };
      return { ok: true, profile: await profileOf(did, loaded.value) };
    },

    /**
     * Changes the fields the edit names, removing any left empty after trimming. Every other field is kept. A record
     * without a generated avatar gains one: its pictures are uploaded first, since an upload is not part of the
     * compare-and-swap, and the save names them only if the record still has none. When the avatar cannot be drawn
     * or uploaded, the edit is saved without it and the next edit tries again. A picture uploaded for a save that
     * then fails is named by no record, and the PDS may delete it (https://atproto.com/specs/blob).
     */
    async edit(
      did: Did,
      raw: { readonly [F in ProfileField]?: unknown },
    ): Promise<{ ok: true; profile: Profile } | ({ ok: false } & EditRefusal)> {
      const parsed = parseEdit(raw);
      if (!parsed.ok) return { ok: false, reason: "field_refused", field: parsed.field, code: parsed.code };
      // A read that fails here is left to the save, which reads again and reports it.
      const loaded = await store.load(did);
      const avatar =
        loaded.ok && !holdsGeneratedAvatar(loaded.value) ? await uploadGeneratedAvatar(options.avatar, did) : undefined;
      let written: unknown = null;
      const saved = await store.save(did, (existing) => {
        const built = withEdit(parsed.edit, existing, options.now());
        if (!built.ok) return built;
        const record = avatar === undefined ? built.record : withGeneratedAvatar(built.record, avatar);
        written = record;
        return { ok: true, record };
      });
      if (!saved.ok) return { ok: false, reason: "code" in saved ? saved.code : saved.failure };
      return { ok: true, profile: await profileOf(did, written) };
    },
  };
}

/** @public */
export type Profiles = ReturnType<typeof createProfiles>;

export type PageStore = RecordStore<PageRecord, PageError>;

/** Why who sees the profile could not be changed. */
export type VisibilityFailure = StoreFailure | PageError | "conflict" | "authorization_unavailable";

export type VisibilityOptions = {
  readonly store: PageStore;
  readonly facts: Pick<AccessFacts, "recordProfileVisibility">;
  /** An ISO 8601 time, for a first page's createdAt. */
  readonly now: () => string;
};

/** The less open of two levels. A failed reread records this. */
const narrower = (left: Visibility, right: Visibility): Visibility => (narrows(left, right) ? right : left);

/**
 * Who sees the member's profile: read from their main page, and changed there and in the authorizer. The two are
 * kept so that a failure halfway never shows the profile to more people than the member chose. A narrowing is
 * recorded with the authorizer before the page is written, a widening only after. When the narrowing's write
 * fails, the page is read again and the level it holds is recorded; a lost answer or another save can leave the
 * page narrower than this call first saw. When that reread fails, the narrower of the level first read and the
 * level asked for is recorded.
 * The level is advisory for now (Alex, 2026-11-30): nothing enforces it on the public profile, so the authorizer's
 * tuples are not reconciled with the PDS records. The page is public on the network, so another app may still show
 * it: the lexicon calls the choice a request to apps.
 */
export function createProfileVisibility(options: VisibilityOptions) {
  const { store, facts } = options;
  /** Records the level; false when the authorizer could not take it. */
  const recorded = (did: Did, visibility: Visibility) =>
    facts.recordProfileVisibility(did, visibility).then(
      () => true,
      () => false,
    );

  return {
    async get(did: Did): Promise<{ ok: true; visibility: Visibility } | { ok: false; reason: StoreFailure }> {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false, reason: loaded.failure };
      return { ok: true, visibility: readVisibility(loaded.value) };
    },

    async set(
      did: Did,
      visibility: Visibility,
    ): Promise<{ ok: true; visibility: Visibility } | { ok: false; reason: VisibilityFailure }> {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false, reason: loaded.failure };
      const before = readVisibility(loaded.value);
      const narrowing = narrows(before, visibility);
      if (narrowing && !(await recorded(did, visibility))) return { ok: false, reason: "authorization_unavailable" };
      const saved = await store.save(did, (existing) => withVisibility(visibility, existing, options.now()));
      if (!saved.ok) {
        if (narrowing) {
          const again = await store.load(did);
          await recorded(did, again.ok ? readVisibility(again.value) : narrower(before, visibility));
        }
        return { ok: false, reason: "code" in saved ? saved.code : saved.failure };
      }
      if (!narrowing && !(await recorded(did, visibility))) return { ok: false, reason: "authorization_unavailable" };
      return { ok: true, visibility };
    },
  };
}

/** @public */
export type ProfileVisibilityOperations = ReturnType<typeof createProfileVisibility>;
