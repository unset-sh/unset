// The profile operations the internal API offers the signed-in member: read their profile, edit its display name
// and description (adding their generated avatar to a record without one), and choose who sees it. The record lives
// in the member's own repo, reached through the ProfileStore port (./store.ts); the handle is the one identity
// verified both ways, or none.
import type { AuthzFacts } from "../authz/index.ts";
import type { Did } from "../identity/index.ts";
import type { DraftPictures } from "./own-documents.ts";
import { type AvatarPorts, type StoredBlob, uploadGeneratedAvatar } from "./generated-avatar.ts";
import {
  type FieldRefusal,
  holdsGeneratedAvatar,
  type ProfileField,
  type ProfileRecord,
  chosenAvatar,
  MAX_AVATAR_BYTES,
  parseEdit,
  readField,
  withEdit,
  withAvatar,
  withGeneratedAvatar,
} from "./profile.ts";
import type { RecordStore, StoreFailure } from "./store.ts";
import { authzLevel, narrows, type PageRecord, readVisibility, type Visibility, withVisibility } from "./visibility.ts";

export type { StoreFailure } from "./store.ts";

export type ProfileStore = RecordStore<ProfileRecord, never>;

export type Profile = {
  readonly did: Did;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
  /** The CID of the picture the member chose (profile.ts `chosenAvatar`); absent shows the generated avatar. */
  readonly avatar?: string;
};

export type ReadFailure = StoreFailure;
export type WriteFailure = StoreFailure | "conflict";
/** A refused edit: a field it named, or why the record could not be read or written. */
export type EditRefusal =
  | ({ readonly reason: "field_refused" } & FieldRefusal)
  | { readonly reason: "avatar_refused"; readonly code: AvatarCode }
  | { readonly reason: WriteFailure };
/**
 * Why a chosen picture was refused: its draft expired or is not the member's, its file is over the lexicon's size, or
 * the draft store did not answer.
 */
export type AvatarCode = "image_draft_missing" | "image_too_large" | "drafts_unavailable";

export type ProfilesOptions = {
  readonly store: ProfileStore;
  /** The member's handle when it verifies against their DID document, else undefined. Never throws. */
  readonly handleOf: (did: Did) => Promise<string | undefined>;
  /** An ISO 8601 time, for a first profile's createdAt. */
  readonly now: () => string;
  /** Whether the account is one of Unset's own, which may take a reserved display name. */
  readonly official: (did: Did) => boolean;
  /** Draws and uploads the member's generated avatar, for a record that has none yet. */
  readonly avatar: AvatarPorts;
  /** The member's picture drafts, and the upload of one draft's WebP to their PDS, for a chosen avatar. */
  readonly pictures: DraftPictures & {
    readonly upload: (
      did: Did,
      webp: Uint8Array,
    ) => Promise<
      { readonly ok: true; readonly file: StoredBlob } | { readonly ok: false; readonly failure: StoreFailure }
    >;
  };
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
    const avatar = chosenAvatar(value);
    return { did, ...(handle === undefined ? {} : { handle }), ...fields, ...(avatar === undefined ? {} : { avatar }) };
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
     * `avatar` names a picture draft to show as the member's avatar in every frame, uploaded first like the generated
     * one, or null to go back to the generated avatar; left out, the avatar is kept.
     */
    async edit(
      did: Did,
      raw: { readonly [F in ProfileField]?: unknown } & { readonly avatar?: string | null },
    ): Promise<{ ok: true; profile: Profile } | ({ ok: false } & EditRefusal)> {
      const parsed = parseEdit(raw, options.official(did));
      if (!parsed.ok) return { ok: false, reason: "field_refused", field: parsed.field, code: parsed.code };
      let picture: StoredBlob | null | undefined = raw.avatar === null ? null : undefined;
      if (typeof raw.avatar === "string") {
        const file = await options.pictures.draft(did, raw.avatar);
        if (file === "unavailable") return { ok: false, reason: "avatar_refused", code: "drafts_unavailable" };
        if (file === undefined) return { ok: false, reason: "avatar_refused", code: "image_draft_missing" };
        if (file.webp.byteLength > MAX_AVATAR_BYTES)
          return { ok: false, reason: "avatar_refused", code: "image_too_large" };
        const uploaded = await options.pictures.upload(did, file.webp);
        if (!uploaded.ok) return { ok: false, reason: uploaded.failure };
        picture = uploaded.file;
      }
      // A read that fails here is left to the save, which reads again and reports it.
      const loaded = await store.load(did);
      const avatar =
        loaded.ok && !holdsGeneratedAvatar(loaded.value) ? await uploadGeneratedAvatar(options.avatar, did) : undefined;
      let written: unknown = null;
      const saved = await store.save(did, (existing) => {
        const built = withEdit(parsed.edit, existing, options.now());
        if (!built.ok) return built;
        const generated = avatar === undefined ? built.record : withGeneratedAvatar(built.record, avatar);
        const record = picture === undefined ? generated : withAvatar(generated, picture);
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

export type PageStore = RecordStore<PageRecord, never>;

/** Why who sees the profile could not be changed. */
export type VisibilityFailure = StoreFailure | "conflict" | "authorization_unavailable";

export type VisibilityOptions = {
  readonly store: PageStore;
  readonly facts: Pick<AuthzFacts, "recordProfileVisibility">;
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
 * Unset enforces the level when it answers a profile (modules/profile), from the authorizer's tuples, which are not
 * reconciled with the PDS records. The page record is public on the network, so another app may still show its
 * cards: the lexicon calls the choice a request to apps.
 */
export function createProfileVisibility(options: VisibilityOptions) {
  const { store, facts } = options;
  /** Records the level; false when the authorizer could not take it. */
  const recorded = (did: Did, visibility: Visibility) =>
    facts.recordProfileVisibility(did, authzLevel(visibility)).then(
      () => true,
      () => false,
    );

  return {
    async get(
      did: Did,
    ): Promise<{ ok: true; visibility: Visibility; chosen: boolean } | { ok: false; reason: StoreFailure }> {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false, reason: loaded.failure };
      // Whether the member ever chose: a page with no level reads as public, but nobody picked that.
      const chosen = typeof loaded.value === "object" && loaded.value !== null && "visibility" in loaded.value;
      return { ok: true, visibility: readVisibility(loaded.value), chosen };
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

    /**
     * Records the level the page holds now. A member who never chose one has no viewer tuples (public is the record's
     * default), so a card they mark for signed-in members would reach nobody until this is recorded. False when the
     * page could not be read or the authorizer could not take it; the card's level stands either way.
     */
    async sync(did: Did): Promise<boolean> {
      const loaded = await store.load(did);
      return loaded.ok && (await recorded(did, readVisibility(loaded.value)));
    },
  };
}

/** @public */
export type ProfileVisibilityOperations = ReturnType<typeof createProfileVisibility>;
