// The profile operations for the signed-in member: read their profile, edit its name and description, and choose who
// sees it. The record lives in their repo behind the ProfileStore port (./store.ts).
import { LARGEST_PICTURE_BYTES } from "@unset-sh/server-kit";
import type { PageReconciled } from "./contracts.ts";
import type { AuthzFacts, ReadAt } from "../../shared/authz/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { DraftPicture, DraftPictures } from "../../shared/documents/own-documents.ts";
import type { CardRepo } from "../../shared/documents/card-repo.ts";
import type { DocumentWrite } from "../../shared/documents/page-commit.ts";
import { lookAtRepo } from "../../shared/documents/put-back.ts";
import { commitProfileAsIs } from "../../shared/documents/repo-head.ts";
import {
  type ProfileField,
  type StoredBlob,
  chosenAvatar,
  PROFILE_COLLECTION,
  profileIn,
  readField,
} from "../../shared/records/profile.ts";
import { type FieldRefusal, type ProfileRecord, parseEdit, withEdit, withAvatar } from "./profile.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import { type Built, createVersionedRecord, type RecordStore } from "../../shared/documents/record-store.ts";
import {
  changeUnread,
  heldFor,
  heldPage,
  holds,
  type Narrowing,
  type Narrowings,
  type ShownLevel,
  stricter,
  WHOLE_PAGE,
} from "../../shared/documents/narrowing.ts";
import {
  authzLevel,
  MAIN_PAGE,
  narrows,
  cardsLevel,
  PAGE_COLLECTION,
  readVisibility,
  type Visibility,
  withVisibility,
} from "../../shared/documents/visibility.ts";

export type { StoreFailure } from "../../shared/store-failure.ts";

export type ProfileStore = RecordStore<ProfileRecord>;

/** The avatar's part in deleting a picture: a member who chose it gets their generated one back. */
export const dropAvatarIn =
  (store: ProfileStore) =>
  async (
    did: Did,
    file: string,
  ): Promise<
    { readonly ok: true; readonly dropped: boolean } | { readonly ok: false; readonly reason: WriteFailure }
  > => {
    const loaded = await store.load(did);
    if (!loaded.ok) return { ok: false, reason: loaded.failure };
    if (chosenAvatar(loaded.value) !== file) return { ok: true, dropped: false };
    // Built from a profile that exists; another picture chosen meanwhile stays.
    let dropped = false;
    const saved = await store.save(did, (existing) => {
      const record = existing as Parameters<typeof withAvatar>[0];
      dropped = chosenAvatar(existing) === file;
      return { ok: true, record: dropped ? withAvatar(record, null) : record };
    });
    return saved.ok ? { ok: true, dropped } : { ok: false, reason: "failure" in saved ? saved.failure : "failed" };
  };

/** Whether avatar `file`, in version `cid` of the member's profile, is a picture they deleted. */
type IsAvatarGone = (did: Did, file: string, cid: string | null) => Promise<"yes" | "no" | "untold">;
const without = (value: unknown) => withAvatar(value as ProfileRecord, null);

/**
 * `repo`, the public one, whose commits of the member's profile leave out an avatar they deleted, which is there again in
 * a repo that was put back: a commit of the profile as it is (repo-head.ts) would count as the member choosing it. While
 * that cannot be told nothing is sent, as if the server had not answered.
 */
export function leavingOutGoneAvatar(repo: CardRepo, isGone: IsAvatarGone): CardRepo {
  const current = async (did: Did, write: DocumentWrite): Promise<DocumentWrite> => {
    if (write.op === "delete" || write.collection !== PROFILE_COLLECTION) return write;
    const file = chosenAvatar(write.record);
    if (file === undefined) return write;
    const gone = await isGone(did, file, await repo.recordCid(write.record));
    if (gone === "untold") throw new Error("nobody can say yet whether the avatar was deleted");
    return gone === "yes" ? { ...write, record: without(write.record) } : write;
  };
  return {
    ...repo,
    async applyWrites(did, writes, swap) {
      // Told as a server that did not answer.
      // ast-grep-ignore: no-silent-catch
      const kept = await Promise.all(writes.map((write) => current(did, write))).catch(() => undefined);
      return kept === undefined ? { ok: false, failure: "pds_unreachable" } : repo.applyWrites(did, kept, swap);
    },
  };
}

/**
 * `store` as if a deleted picture were not the avatar, which it is again in a repo that was put back to an earlier state:
 * the member sees what others see, and no save here brings it back. `isGone`: of avatar `file` in version `cid`; `untold`
 * until the index has that version. `commit`: the profile as it is, for a member who chooses the same picture again: a
 * server makes no commit of a record it is given unchanged (putRecord), and only one says that they chose it.
 */
export function withoutGoneAvatar(
  store: ProfileStore,
  isGone: IsAvatarGone,
  commit: (did: Did) => Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: WriteFailure }>,
): ProfileStore {
  const goneFrom = async (did: Did, value: unknown, cid: string | null) => {
    const file = chosenAvatar(value);
    // Not told is told to the caller, which says that it cannot be read now.
    // ast-grep-ignore: no-silent-catch
    return file === undefined ? "no" : isGone(did, file, cid).catch(() => "unread" as const);
  };
  const unreadable = { ok: false, failure: "pds_unreachable" } as const;
  return {
    async load(did) {
      const loaded = await store.load(did);
      if (!loaded.ok) return loaded;
      const gone = await goneFrom(did, loaded.value, loaded.cid);
      if (gone === "unread") return unreadable;
      return gone === "no" ? loaded : { ...loaded, value: without(loaded.value) };
    },
    async save<E extends string>(did: Did, build: (existing: unknown, cid: string | null) => Built<ProfileRecord, E>) {
      const loaded = await store.load(did);
      if (!loaded.ok) return loaded;
      const gone = await goneFrom(did, loaded.value, loaded.cid);
      if (gone === "no") return store.save(did, build);
      if (gone !== "yes") return unreadable;
      // Another version than the one that was looked at is not written over.
      const saved = await store.save<E | "moved">(did, (existing, cid) =>
        cid === loaded.cid ? build(without(existing), cid) : { ok: false, code: "moved" },
      );
      if ("code" in saved)
        return saved.code === "moved" ? { ok: false, failure: "conflict" } : { ok: false, code: saved.code };
      if (!saved.ok || saved.cid !== loaded.cid) return saved;
      const again = await commit(did);
      return again.ok ? saved : again;
    },
  };
}

export type Profile = {
  readonly did: Did;
  readonly handle?: string;
  readonly displayName?: string;
  readonly description?: string;
  /** The CID of the picture the member chose (profile.ts `chosenAvatar`); absent shows the generated avatar. */
  readonly avatar?: string;
};
/** The member's own profile with the version of its record (./store.ts `createVersionedRecord`). */
export type OwnProfile = Profile & { readonly cid: string };

export type ReadFailure = StoreFailure;
export type WriteFailure = StoreFailure | "conflict";
/** A refused edit: a field it named, or why the record could not be read or written. */
export type EditRefusal =
  | ({ readonly reason: "field_refused" } & FieldRefusal)
  | { readonly reason: "avatar_refused"; readonly code: AvatarCode }
  | { readonly reason: WriteFailure };
/**
 * Why a chosen picture was refused: its draft expired or is not the member's, it is over the lexicon's size, or the
 * draft store did not answer.
 */
export type AvatarCode = "image_draft_missing" | "image_too_large" | "drafts_unavailable";

export type ProfilesOptions = {
  readonly store: ProfileStore;
  /** The member's handle when it verifies against their DID document, else undefined. Never throws. */
  readonly handleOf: (did: Did) => Promise<string | undefined>;
  /** An ISO 8601 time, for a first profile's createdAt. */
  readonly now: () => string;
  /** Finds or makes the member's private space, which a member's server must be able to keep. */
  readonly privateSpace: (
    did: Did,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: StoreFailure }>;
  /** Whether the account is one of Unset's own, which may take a reserved display name. */
  readonly official: (did: Did) => boolean;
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
  const store = createVersionedRecord(options.store);
  const profileOf = async (did: Did, { value, cid }: { value: unknown; cid: string }): Promise<OwnProfile> => {
    const handle = await options.handleOf(did);
    const shown = profileIn(value);
    const fields: { [F in ProfileField]?: string } = {};
    for (const field of ["displayName", "description"] as const) {
      const read = readField(field, shown);
      if (read !== undefined) fields[field] = read;
    }
    const avatar = chosenAvatar(shown);
    return {
      did,
      cid,
      ...(handle === undefined ? {} : { handle }),
      ...fields,
      ...(avatar === undefined ? {} : { avatar }),
    };
  };

  return {
    async get(did: Did): Promise<{ ok: true; profile: OwnProfile } | { ok: false; reason: ReadFailure }> {
      const loaded = await store.load(did);
      if (!loaded.ok) return { ok: false, reason: loaded.failure };
      return { ok: true, profile: await profileOf(did, loaded) };
    },

    /**
     * Changes the fields the edit names, removing any left empty after trimming; other fields are kept.
     * `avatar` names a picture draft to show, or null for no chosen picture; left out, the avatar is kept.
     * `cid` is the version the edit was chosen over: a record changed since, in any field, is a conflict.
     * A first profile makes someone a member, so it is written only once their private space is there.
     */
    async edit(
      did: Did,
      raw: { readonly [F in ProfileField]?: unknown } & { readonly avatar?: string | null },
      cid: string,
    ): Promise<{ ok: true; profile: OwnProfile } | ({ ok: false } & EditRefusal)> {
      const parsed = parseEdit(raw, options.official(did));
      if (!parsed.ok) return { ok: false, reason: "field_refused", field: parsed.field, code: parsed.code };
      if (cid === "") {
        const space = await options.privateSpace(did);
        if (!space.ok) return { ok: false, reason: space.failure };
      }
      let picture: StoredBlob | null | undefined = raw.avatar === null ? null : undefined;
      let draft: DraftPicture | undefined;
      if (typeof raw.avatar === "string") {
        const file = await options.pictures.draft(did, raw.avatar);
        if (file === "unavailable") return { ok: false, reason: "avatar_refused", code: "drafts_unavailable" };
        if (file === undefined) return { ok: false, reason: "avatar_refused", code: "image_draft_missing" };
        if (file.webp.byteLength > LARGEST_PICTURE_BYTES)
          return { ok: false, reason: "avatar_refused", code: "image_too_large" };
        const uploaded = await options.pictures.upload(did, file.webp);
        if (!uploaded.ok) return { ok: false, reason: uploaded.failure };
        picture = uploaded.file;
        draft = file;
      }
      const fields = [...Object.keys(parsed.edit), ...(picture === undefined ? [] : ["avatar"])];
      const saved = await store.save(did, { cid, fields }, (existing) => {
        const { record } = withEdit(parsed.edit, existing, options.now());
        return picture === undefined ? record : withAvatar(record, picture);
      });
      if (!saved.ok) return { ok: false, reason: saved.failure };
      await draft?.saved();
      return { ok: true, profile: await profileOf(did, saved) };
    },
  };
}

/** @public */
export type Profiles = ReturnType<typeof createProfiles>;

/** The member's public repo, as their page's level is read and written there. */
export type PageStore = Pick<CardRepo, "latestCommit" | "loadPage" | "loadCard" | "listRecords" | "applyWrites">;

/** Why who sees the profile could not be changed. */
export type VisibilityFailure = StoreFailure | "conflict" | "authorization_unavailable" | "inactive";

export type VisibilityOptions = {
  readonly store: PageStore;
  readonly facts: Pick<AuthzFacts, "readingNow" | "recordProfileVisibility" | "narrowProfileVisibility">;
  readonly narrowings: Narrowings;
  /** Whether the member's account is active, asked right before the page is opened to more people. */
  readonly active: (did: Did) => Promise<boolean>;
  /** What others are shown now, told without the member's PDS; left out, nobody can tell. */
  readonly shownLevel?: ShownLevel;
  /** An ISO 8601 time, for a first page's createdAt. */
  readonly now: () => string;
  /** Waits between tries of a level the authorizer refused; a timer unless a test stands in. */
  readonly pause?: (ms: number) => Promise<void>;
};

/** The waits before the second and third try of a level, so a blip in the authorizer does not leave it stale. */
const RETRY_MS = [100, 400] as const;

/**
 * Who sees the member's profile: read from their main page, changed there and in the authorizer. A narrowing is
 * recorded (shared/documents/narrowing.ts) before anything else and holds from then on: a failure after that leaves it to
 * the page job's `resume`, and nothing here goes back to the wider level. A widening reaches the page first, then
 * the authorizer. Each level is tried three times. Readers (modules/profile/visible-cards.ts) hold a page to the
 * stricter of its record, the unfinished change and the recorded level; `sync` reconciles that level. The page
 * record is public on the network, so another app may still show its cards. A save swaps on the repo head read before
 * its page: whatever was written meanwhile, a newer level most of all, refuses it.
 */
export function createProfileVisibility(options: VisibilityOptions) {
  const { store, facts, narrowings } = options;
  const pause = options.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** Records the level, trying three times; false when the authorizer took none of them. */
  async function recorded(did: Did, visibility: Visibility, readAt: ReadAt): Promise<boolean> {
    for (const wait of [0, ...RETRY_MS]) {
      if (wait > 0) await pause(wait);
      const landed = await facts.recordProfileVisibility(did, authzLevel(visibility), readAt).then(
        () => true,
        () => false,
      );
      if (landed) return true;
    }
    return false;
  }

  /** Asked before each read of a page whose level is recorded; null when the database cannot say. */
  const readingNow = (): Promise<ReadAt | null> => facts.readingNow().catch(() => null);
  /** Why the page may not be opened to more people now; undefined when it may. */
  const stopsOpening = async (did: Did): Promise<VisibilityFailure | undefined> => {
    const active = await options.active(did).catch(() => null);
    if (active === null) return "authorization_unavailable";
    return active ? undefined : "inactive";
  };
  const load = async (did: Did) => {
    const head = await store.latestCommit(did);
    if (!head.ok) return head;
    const page = await store.loadPage(did);
    return page.ok ? { ok: true as const, value: page.value, head: head.cid } : page;
  };
  /** One commit over what `load` read, even when the level is the same: it moves the head, so an older save cannot land. */
  const save = async (
    did: Did,
    visibility: Visibility,
    over: { readonly value: unknown; readonly head: string },
  ): Promise<VisibilityFailure | undefined> => {
    const { record } = withVisibility(visibility, over.value, options.now());
    const op = over.value === null ? "create" : "update";
    const write = { op, collection: PAGE_COLLECTION, rkey: MAIN_PAGE, record } as const;
    const saved = await store.applyWrites(did, [write], over.head);
    if (saved.ok) return undefined;
    return saved.failure === "unconfirmed" ? "pds_unreachable" : saved.failure;
  };
  /**
   * Reconciles the authorizer with the page: records the level its record holds now, or the stricter one of an
   * unfinished change, so a failed write or a change another app made takes effect. A repo in an older state than one
   * known here, as from a backup, may still have the page from before it was closed, so it only takes away.
   */
  async function reconcile(did: Did): Promise<PageReconciled> {
    const readAt = await readingNow();
    if (readAt === null) return "unread";
    // Told as a page nobody could read, which the page job reports and tries again.
    // ast-grep-ignore: no-silent-catch
    const looked = await lookAtRepo({ repo: store, narrowings }, did).catch(() => undefined);
    if (looked === undefined) return "unread";
    const held = heldFor(await narrowings.of(did), WHOLE_PAGE);
    const stored = readVisibility(looked.page);
    const level = held === undefined ? stored : stricter(stored, held.level);
    // Nobody can say yet whether the member opened it; others are shown it as it was closed (narrowing.ts `outsideRead`).
    if (looked.state === "unproven") return "kept";
    if (looked.state === "current") {
      if (!(await recorded(did, level, readAt))) return "unread";
      return looked.complete ? "now" : "partly";
    }
    return facts.narrowProfileVisibility(did, authzLevel(level)).then(
      (narrowed) => (narrowed && looked.complete ? "older" : "kept"),
      () => "unread",
    );
  }

  /**
   * `set` when the page itself cannot be read. A change to fewer people is recorded all the same, and the page job
   * writes it later; one to more people changes nothing. When neither is certain the level is recorded too, since it
   * can only close the page, but the answer has no `narrowing`: the member is not told that it is saved.
   */
  const setUnread = async (did: Did, visibility: Visibility, reason: VisibilityFailure) => {
    const row = (await narrowings.of(did)).find((each) => each.card === WHOLE_PAGE);
    const change = changeUnread(visibility, await options.shownLevel?.(did, WHOLE_PAGE), row);
    if (change === "wider") return { ok: false as const, reason };
    const ask = { card: WHOLE_PAGE, level: visibility, ownLevel: null, withPage: false, sourceCid: null };
    const narrowing = await narrowings.begin(did, ask);
    return { ok: false as const, reason, ...(change === "narrower" ? { narrowing } : {}) };
  };

  return {
    /** The member's level, as an unfinished change holds it, and where that change stands. `stored`: what the page says, null without one. */
    async get(did: Did): Promise<
      | {
          ok: true;
          visibility: Visibility;
          chosen: boolean;
          stored: Visibility | null;
          unfinished?: "moving" | "conflict";
          putBack?: true;
        }
      | { ok: false; reason: StoreFailure }
    > {
      const loaded = await store.loadPage(did);
      if (!loaded.ok) return { ok: false, reason: loaded.failure };
      const held = heldFor(await narrowings.of(did), WHOLE_PAGE);
      const stored = readVisibility(loaded.value);
      // Whether the member ever chose: a page with no level reads as public, but nobody picked that.
      const chosen = typeof loaded.value === "object" && loaded.value !== null && "visibility" in loaded.value;
      return {
        ok: true,
        visibility: held === undefined ? stored : stricter(stored, held.level),
        chosen: chosen || held !== undefined,
        stored: loaded.value === null ? null : stored,
        ...(held?.state === "moving" || held?.state === "conflict" ? { unfinished: held.state } : {}),
        ...(held?.putBack === true ? { putBack: true } : {}),
      };
    },

    /**
     * The level the page's cards are copied to its audiences at (page/visibility.ts), as an unfinished change holds it;
     * null when it cannot be read.
     */
    async cardsLevel(did: Did): Promise<Visibility | null> {
      const loaded = await store.loadPage(did);
      return loaded.ok ? cardsLevel(heldPage(did, loaded.value, await narrowings.of(did))) : null;
    },

    /**
     * Sets the level. `withdraw` takes the audiences' copies away before the page changes. `narrowing` is the recorded
     * change, for `landed` once the cards have moved and the audiences are published; on a failure it stays in force.
     */
    async set(
      did: Did,
      visibility: Visibility,
      withdraw: (did: Did) => Promise<boolean> = () => Promise.resolve(true),
    ): Promise<
      | { ok: true; visibility: Visibility; narrowing?: Narrowing }
      | { ok: false; reason: VisibilityFailure; narrowing?: Narrowing }
    > {
      const readAt = await readingNow();
      if (readAt === null) return { ok: false, reason: "authorization_unavailable" };
      const ask = { card: WHOLE_PAGE, level: visibility, ownLevel: null, withPage: false, sourceCid: null };
      // Before the PDS is asked, which may take long: what others are shown now is known here. A choice recorded before
      // its turn (modules/page/level-turns.ts) stays as it is: a later one, still waiting, names its version.
      const same = (change: Narrowing | undefined) =>
        change?.state === "moving" && change.level === visibility ? change : undefined;
      const current = async () => (await narrowings.of(did)).find((each) => each.card === WHOLE_PAGE);
      const shown = await options.shownLevel?.(did, WHOLE_PAGE);
      if (shown !== undefined && narrows(shown, visibility) && same(await current()) === undefined)
        await narrowings.begin(did, ask);
      const loaded = await load(did);
      if (!loaded.ok) return setUnread(did, visibility, loaded.failure);
      const row = await current();
      const stored = readVisibility(loaded.value);
      const held = row !== undefined && holds(row) ? row : undefined;
      const before = held === undefined ? stored : stricter(stored, held.level);

      // The level it already has is recorded too: a wider one sent before it may still be on its way.
      if (visibility !== "public" && !narrows(visibility, before)) {
        const narrowing = same(row) ?? (await narrowings.begin(did, ask));
        if (!(await withdraw(did))) return { ok: false, reason: "pds_unreachable", narrowing };
        if (!(await recorded(did, visibility, readAt)))
          return { ok: false, reason: "authorization_unavailable", narrowing };
        const failure = await save(did, visibility, loaded);
        return failure === undefined ? { ok: true, visibility, narrowing } : { ok: false, reason: failure, narrowing };
      }

      // Whoever asked was active then; they have waited for the page's turn since, and wait for the copies below.
      const barred = await stopsOpening(did);
      if (barred !== undefined) return { ok: false, reason: barred };
      // Asking for more people: until that is done the page stays as it was. A failure leaves it to the member when they
      // had closed the page and that was not finished yet.
      const asked = held === undefined ? undefined : await narrowings.update(did, held, { state: "conflict" });
      if (asked === null) return { ok: false, reason: "conflict" };
      if (!(await withdraw(did))) return { ok: false, reason: "pds_unreachable" };
      // Else everyone is held to the level from before, and the page job writes that one back if this never ends.
      const kept = asked ?? (before === "public" ? row : await narrowings.begin(did, { ...ask, level: before }));
      const failure = (await stopsOpening(did)) ?? (await save(did, visibility, loaded));
      if (failure !== undefined) return { ok: false, reason: failure };
      if (!(await recorded(did, visibility, readAt))) return { ok: false, reason: "authorization_unavailable" };
      if (kept === undefined) return { ok: true, visibility };
      if (visibility === "public") {
        // Written over a page that was put back, it was left to the member (put-back.ts), who chose just now.
        const now = await current();
        await narrowings.clear(did, now?.version === kept.version ? now : kept);
        return { ok: true, visibility };
      }
      return { ok: true, visibility, narrowing: await narrowings.begin(did, ask) };
    },

    /**
     * Finishes `held`, a change to the whole page: its level reaches the authorizer, then the page if it is still open
     * to more. Without a page none is made: one that was deleted stays so, and it cannot be told from a first choice whose
     * page was never made. The change is then the member's to end (`conflict`), and holds until they choose again, so no
     * first page is made for more people than they chose.
     */
    async resume(did: Did, held: Narrowing): Promise<boolean> {
      const readAt = await readingNow();
      if (readAt === null || !(await recorded(did, held.level, readAt))) return false;
      const loaded = await load(did);
      if (!loaded.ok) return false;
      if (loaded.value === null) {
        if ((await commitProfileAsIs(store, did, loaded.head))?.ok === false) return false;
        await narrowings.update(did, held, { state: "conflict" });
        return true;
      }
      // Saved even when the page has the level already: that moves the head, so a wider page still on its way is refused.
      return (await save(did, stricter(readVisibility(loaded.value), held.level), loaded)) === undefined;
    },

    reconcile,

    /** `reconcile`, for who only asks whether the page and the authorizer answered. */
    async sync(did: Did): Promise<boolean> {
      return (await reconcile(did)) !== "unread";
    },
  };
}
