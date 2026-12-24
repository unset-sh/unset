// The caller's main page: who sees their profile. Each route asks the authorizer before it acts; choosing who sees the profile is changing it, so the routes ask about the profile.
import { Elysia, status as answer, t } from "elysia";
import { authz, isActiveMember } from "../../shared/http/route-guards.ts";
import type { Authorizer } from "../../shared/authz/index.ts";
import type { Did } from "../../shared/identity/index.ts";
import type { CardRepo, SpaceCardRepo } from "../../shared/documents/card-repo.ts";
import {
  type CardMoves,
  dropLeftCopy,
  landed,
  moveInside,
  pictureFiles,
  rehomeCards,
  undecidedCards,
  chooseCardVisibility,
} from "./card-visibility.ts";
import { heldFor, type Narrowings, pictureRow, type ShownLevel, stricter } from "../../shared/documents/narrowing.ts";
import type { LibraryImagesPort, PrivateImagesPort } from "../image/contracts.ts";
import { addPicture, listPictures } from "./pictures.ts";
import { holdPicture, keepPicture, type PictureDeletion, tryPicture } from "./picture-deletion.ts";
import {
  type DraftPictures,
  holdDeletes,
  inReadingOrder,
  readOwnedPages,
  saveOwnedPages,
} from "../../shared/documents/own-documents.ts";
import type { StoreFailure } from "../../shared/store-failure.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import { NoBody } from "../../shared/http/schema.ts";
import { unreachable } from "../../utils/unreachable.ts";
import type { SessionsPort } from "../session/contracts.ts";
import {
  BadBody,
  CardMissing,
  CardVisibilityAnswer,
  CardVisibilityBody,
  CardVisibilityParams,
  PageBody,
  PageEditBody,
  LevelRefused,
  PageRefused,
  NewPictureAnswer,
  NewPictureBody,
  NewPictureRefused,
  PictureHeldBody,
  PictureParams,
  PictureQuery,
  PicturesBody,
  ReadFailed,
  CardLevelConflict,
  WriteConflict,
  WriteFailed,
} from "./model.ts";
import {
  DocumentEditBody,
  namesEachCardOnce,
  OwnedDocumentsBody,
  savedBody,
  SavedDocumentsBody,
} from "../../shared/http/document-schema.ts";
import type { PagesPort, Visibility } from "./contracts.ts";
import type { PicturesLeft } from "./copies.ts";
import type { LastTry } from "./loose-pictures.ts";
import type { Chosen } from "./level-turns.ts";
import { OPEN_SCREEN, type TextScreen, type Where } from "../../shared/text-safety/screen.ts";

export type PageDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly pages: PagesPort;
  /** The caller's unfinished changes to fewer people. */
  readonly narrowings: Narrowings;
  /** What others are shown of the caller's page now, told without their PDS. */
  readonly shownLevel: ShownLevel;
  readonly cards: CardRepo;
  /** The same over the member's personal space, where their private cards live (libs/atproto/pds/space-repo.ts). */
  readonly privateCards: SpaceCardRepo;
  /** The member's uploaded drafts (modules/image/upload.ts), which a content write may publish. */
  readonly images: DraftPictures;
  readonly authorizer: Authorizer;
  /**
   * Reconciles cumulative audience copies (modules/page/audience-copies.ts). Withdrawal precedes source changes
   * that may remove data. False is reported to the caller; a retry uses current canonical records.
   */
  readonly audiences: {
    readonly publish: (did: Did) => Promise<boolean>;
    readonly withdraw: (did: Did) => Promise<boolean>;
    /** Records that a change needing no withdrawal owes them a publication; false when it must not be made. */
    readonly expect: (did: Did) => Promise<boolean>;
    /** Which pictures a change took off the last public card can still be public (copies.ts). */
    readonly picturesLeft: (did: Did) => Promise<PicturesLeft>;
    /** The files of pictures that no try can make private (copies.ts). */
    readonly lastTry: (did: Did) => Promise<LastTry>;
    /**
     * The owner's page lease, which every write to the page needs; held across withdrawal, source mutation and
     * publication. Throws when the page stays busy (shared/busy.ts), which the server answers with 503 `busy`. It
     * writes nothing more once the member chooses again who sees the page (level-turns.ts).
     */
    run<T>(did: Did, operation: () => Promise<T>): Promise<T>;
    /**
     * As `run`, for the caller's choice of who sees their page: one for fewer people holds before its turn comes, and a
     * later choice stops an earlier one (level-turns.ts). `leave` is called when the page job has something left to do.
     * Throws as `run` does when nothing of it holds.
     */
    choose<T>(
      did: Did,
      visibility: Visibility,
      change: () => Promise<T>,
      leave: () => Promise<void>,
    ): Promise<Chosen<T>>;
    /** Whether the work `run` started still has the page's lease. */
    readonly held: () => boolean;
  };
  /** A card's pictures move with it between the repo and the space, read from wherever they are now. */
  readonly libraryImages: Pick<LibraryImagesPort, "readStored">;
  readonly privateImages: PrivateImagesPort;
  /** A picture deleted while it is the avatar takes the avatar back to the generated one first. */
  readonly dropAvatar: PictureDeletion["dropAvatar"];
  /** Queues the page for the page job, which moves again the cards a level change left in the wrong place. */
  readonly pageChanges: { enqueue(did: Did): Promise<void> };
  /** The automatic text checks on what a save writes (shared/text-safety). Left out, nothing is checked. */
  readonly textScreens?: (where: Where) => TextScreen;
};

/** Refusals only the member can lift; until then nothing can finish their change. */
const NEEDS_SIGN_IN: ReadonlySet<string> = new Set(["session_ended", "scope_missing"]);

/** The answer when the caller's pictures could not be read. */
function picturesUnread(failure: StoreFailure) {
  switch (failure) {
    case "session_ended":
      return answer(401, problem(401, failure));
    case "scope_missing":
      return answer(403, problem(403, failure));
    case "failed":
      return answer(502, problem(502, failure));
    case "pds_unreachable":
      return answer(503, problem(503, failure));
    default:
      return unreachable(failure);
  }
}

export function plugin({
  sessions,
  pages,
  narrowings,
  shownLevel,
  cards,
  privateCards,
  images,
  authorizer,
  audiences,
  libraryImages,
  privateImages,
  dropAvatar,
  pageChanges,
  textScreens = () => OPEN_SCREEN,
}: PageDeps) {
  const moves: CardMoves = {
    stores: { public: cards, private: privateCards },
    files: pictureFiles({ public: libraryImages.readStored, private: privateImages.read }),
    narrowings,
    shownLevel,
    withdraw: audiences.withdraw,
    expect: audiences.expect,
    now: () => new Date().toISOString(),
    held: audiences.held,
  };
  return new Elysia({ name: "page" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/page/documents",
      {
        authz: { resource: "profile", action: "read", whileInactive: "own page" },
        response: {
          200: OwnedDocumentsBody,
          401: PageRefused[401],
          403: PageRefused[403],
          502: ReadFailed,
          503: PageRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's cards",
          description:
            "Reads the caller's main page and the cards it lists, including a page that is not public. `cards` " +
            "holds every card a reader would show, in page order, in the public profile's shape (`kind`, `surface`, " +
            "the typed body, `layout`), each with its record key and the CID a later save must swap on. `unfinished` marks " +
            "a card others are already kept from while its move is written (`moving`), or until the caller chooses " +
            "(`conflict`); `deleting` says that the change is a deletion. `versions` holds the public copy of a card whose private one differs; " +
            "`PUT /me/page/cards/:rkey/visibility` with `keep` ends that. No card is left out because it is being moved: " +
            "when that cannot be told the answer is `busy` (503). `noPage`: the caller has no page yet, and their first save " +
            "says so with `firstPage`. `pageGone`: the page is missing though the caller had one or chose who sees it, and nothing can be " +
            "saved to it until they choose who sees it. `picturesPublic`: pictures that no public card shows any more can " +
            "still be opened by anyone, until the server has made them private. `picturesStay`: some that another app stored " +
            "larger than 1,500,000 bytes or in another form can too, and the server cannot make those private: the caller " +
            "can delete them in their pictures (`listed`), with that app (`unlisted`), or some each way (`both`). `picturesRetried`: the last " +
            "try could not read one of them, so it may yet be made private. Every change " +
            "to the cards or who sees them says both. `scope_missing` (403): the sign-in has no permission for " +
            "the caller's private cards, so they cannot be listed; sign in again.",
          tags: ["page"],
        },
      },
      async ({ session, status }) => {
        const owned = await readOwnedPages({ public: cards, private: privateCards, narrowings }, session.did);
        if (owned === "busy") return status(503, problem(503, "busy"));
        if (owned === "late") return status(503, problem(503, "pds_unreachable"));
        const { open: read, closed: spaceRead, changes: unfinished, noPage, pageGone } = owned;
        // A sign-in without the space permission cannot tell whether an earlier one left private cards there, so it gets
        // no list without them: the member signs in again.
        const result = read.ok ? spaceRead : read;
        if (read.ok && result.ok) {
          const own = result.cards;
          const moved = new Set(own.map((card) => card.rkey));
          const marked = (card: (typeof own)[number]) => {
            const change = heldFor(unfinished, card.rkey);
            if (change?.state !== "moving" && change?.state !== "conflict") return card;
            if (change.deletes === true) return { ...card, unfinished: change.state, deleting: true as const };
            if (change.state === "conflict")
              return {
                ...card,
                unfinished: change.state,
                ...(change.putBack === true ? { putBack: true as const } : {}),
              };
            const { visibility: before, ...rest } = card;
            const chosen = change.ownLevel;
            // The level the caller chose, though the card may still name the one before; a stricter one there stays.
            return {
              ...rest,
              ...(chosen === null ? {} : { visibility: before === undefined ? chosen : stricter(before, chosen) }),
              unfinished: change.state,
            };
          };
          // The public copy of a card still on its way out says nothing the private one does not.
          const versions = read.cards.filter(
            (card) => moved.has(card.rkey) && heldFor(unfinished, card.rkey)?.state !== "moving",
          );
          return {
            cards: inReadingOrder(
              read.cards.filter((card) => !moved.has(card.rkey)),
              own,
            ).map(marked),
            ...(versions.length === 0 ? {} : { versions: versions.map(marked) }),
            ...(noPage ? { noPage: true as const } : {}),
            ...(pageGone ? { pageGone: true as const } : {}),
            ...(await audiences.picturesLeft(session.did)),
          };
        }
        if (result.ok) return status(502, problem(502, "failed"));
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .put(
      "/me/page/cards/:rkey/visibility",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        params: CardVisibilityParams,
        body: CardVisibilityBody,
        response: {
          200: CardVisibilityAnswer,
          401: PageRefused[401],
          403: PageRefused[403],
          404: CardMissing,
          409: CardLevelConflict,
          502: WriteFailed,
          503: PageRefused[503],
          ...ALWAYS,
          400: BadBody,
        },
        detail: {
          summary: "Choose who sees one of the caller's cards",
          description:
            "Sets the card's own level (public, followers, friends, chosen/close friends, only-me, the legacy levels, " +
            "or null to follow the page). Higher audiences include lower ones. A card " +
            "whose level, against the page's, is not public is moved into the caller's personal space; a public one " +
            "back into their repo: written in the new place first, then deleted from the old. Its pictures go with it, " +
            "and a picture no other public card shows leaves the repo. `failed`: a picture could not be read. `conflict`: the card " +
            "is no longer at `cid`. `scope_missing`: the sign-in predates the space permission; sign in again. " +
            "A change to fewer people is recorded first and holds everyone else from then on; when a later step fails " +
            "the answer is `unfinished` and the server goes on with it. `conflict` too when the card has two versions " +
            "that differ: neither is shown to anyone else until one is sent with `keep`; and when a card to be made " +
            "public names a private picture that was replaced since, which publishes nothing. Audience copies are withdrawn " +
            "before the change, and published again after it. For a change to more people `late` says that failed: the " +
            "card is changed, and the server publishes them later. While the caller's PDS does not answer, a change " +
            "to fewer people is recorded and answered `unfinished`, and one to more people is refused (503). `page_gone`: " +
            "it cannot be finished while the caller has no page; choosing who sees the page makes one, and the server goes on.",
          tags: ["page"],
        },
      },
      async ({ session, params, body, status }) =>
        audiences.run(session.did, async () => {
          const { did } = session;
          const level = body.visibility === null ? {} : { visibility: body.visibility };
          const result = await chooseCardVisibility(
            moves,
            did,
            params.rkey,
            body.cid,
            body.visibility,
            body.keep === true ? "choice" : "member",
          );
          if (result.ok) {
            // A card for signed-in members reaches them through the page's level, recorded here if never before.
            if (result.visibility === "signed-in") await pages.sync(did);
            const published = await audiences.publish(did);
            if (published) {
              if (result.narrowing !== undefined) await landed(narrowings, did, [result.narrowing]);
              return { cid: result.cid, ...level, ...(await audiences.picturesLeft(did)) };
            }
            const late = result.narrowing === undefined;
            if (late && !(await audiences.expect(did))) return status(503, problem(503, "pds_unreachable"));
            await pageChanges.enqueue(did);
            return {
              cid: result.cid,
              ...level,
              ...(late ? { late } : { unfinished: "moving" as const }),
              ...(await audiences.picturesLeft(did)),
            };
          }
          const { reason } = result;
          // Others are held to it already and the page job finishes it; a dead grant needs the member first.
          const left = heldFor(await narrowings.of(did), params.rkey);
          // A deletion that still waits is not what was asked, though it names no level of its own either.
          const changing =
            left?.state === "moving" &&
            left.deletes !== true &&
            left.ownLevel === body.visibility &&
            result.unsure !== true;
          // Trying again does not help until the member has a page.
          if (reason === "page_gone") return status(409, problem(409, reason));
          if (changing && !NEEDS_SIGN_IN.has(reason)) {
            await pageChanges.enqueue(did);
            return { cid: body.cid, ...level, unfinished: "moving" as const };
          }
          switch (reason) {
            case "session_ended":
              return status(401, problem(401, reason));
            case "scope_missing":
              return status(403, problem(403, reason));
            case "not_found":
              return status(404, problem(404, reason));
            case "conflict":
            case "two_versions":
              return status(409, problem(409, "conflict"));
            case "failed":
            case "page_invalid":
            case "unconfirmed":
              return status(502, problem(502, "failed"));
            case "pds_unreachable":
              return status(503, problem(503, reason));
            default:
              return unreachable(reason);
          }
        }),
    )
    .patch(
      "/me/page/documents",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: DocumentEditBody,
        response: {
          200: SavedDocumentsBody,
          401: PageRefused[401],
          403: PageRefused[403],
          503: PageRefused[503],
          ...ALWAYS,
          400: BadBody,
        },
        detail: {
          summary: "Save the cards the caller changed",
          description:
            "One com.atproto.repo.applyWrites commit of the records that changed, swapped on the repo commit read " +
            "before them, so a write in between refuses it. Each named card's stored CID must still be the one the " +
            "editor opened. A text or `surface` change updates that markdown card; a picture its " +
            "words show is one it lists or another of the caller's own (`image_address` otherwise). A picture of theirs that is in " +
            "their other store is copied, as one chosen from their pictures is. `delete: true` deletes a " +
            "card of any kind and removes its page entries; nobody else sees it from the request on, and when the " +
            "deletion does not finish it is in `undeleted`: the server tries again (`again`), or, after a refusal, the " +
            "caller deletes it again or chooses who sees it. `place: true`, with a rkey, CID and an optional " +
            "`layout`, places a card of any kind without writing its record, so a save that only moves cards " +
            "does not send their content. `restyle: true`, with a rkey, CID, `surface` and an optional " +
            "`layout`, places a card of any kind and writes its record with only `surface` changed; a surface " +
            "its kind does not offer (filled on pictures or code), or a kind this version does not know, is " +
            "`surface_invalid`. `content`, with a rkey and CID, writes the content of a card of any kind but " +
            "markdown in the shape the read gives it (`kind` and its body, without `surface`), and places the card " +
            "as `place` does. A pictures, projects or article body's `labels` are the card record's self-labels " +
            "(sh.unset.card `labels`); absent removes them. The body replaces every field the read shows, each item, button and image whole; a " +
            "link, or a project item's address, that is not http or https, which the read leaves out, is dropped. " +
            "The record's other fields, the " +
            "content's other keys and contact buttons of a kind this version does not know are kept, the buttons " +
            "after the written ones. Its kind must be the stored card's (`kind_mismatch`). An image use names a " +
            "library image already on the card or another of the caller's own (`image_new` otherwise), or a draft " +
            "from `POST /me/images` as " +
            "`{draft, alt, crop?}`: the save sends the draft's file to the caller's PDS and creates its library " +
            "image (sh.unset.embed.image) in the same commit as the card, one image per draft however often it is " +
            "used. A draft that expired or is not the caller's is `image_draft_missing`; a draft store that does not " +
            "answer leaves the card unsaved. A picture is listed once " +
            "(`image_repeat`): a pictures card stored with the same picture twice refuses every change that keeps " +
            "both until the duplicate is removed. The whole record is checked against the lexicon; a refusal names the first refused " +
            "`field` inside the content (`title`, `items/2/uri`, `buttons/0/address`, `images/1/alt`, `cover`): a " +
            "link that is not http or https (`uri_scheme`), an email that is not one plain address " +
            "(`email_invalid`), a lexicon length (`text_too_long`, `list_too_long`) or another lexicon rule, such " +
            "as a `publishedAt` that is not a datetime (`content_invalid`). A card holding a web address on the " +
            "known-abuse list is `content_refused`, with no field (shared/text-safety). Content sent back as it was read " +
            "writes nothing. A layout the save " +
            "changes must fit the board at that card's kind's sizes " +
            "(`layout_invalid`). An empty rkey, with an empty CID, creates a card and adds it to the page in that same " +
            "commit; a page that cannot list it refuses it (`page_full`, `page_invalid`). Its `key`, a TID the editor " +
            "chose, is the new record's key, so a create sent again after a lost answer cannot make the card twice: a " +
            "key that already holds a card, in the repo or the personal space, is a conflict and that card is left as " +
            "it is. An entry with `text` or `content` says in `audience` whom its " +
            "editor showed as reading it: the card's own level, else the page's. When more people would read it now, " +
            "nothing of that entry is written, its pictures included, and it is `audience_widened`; fewer is no " +
            "refusal, and no `audience` counts as only the caller. The page is rewritten only " +
            "when its entries change: the named cards fill, in the request's order, the places they held (new cards " +
            "go last), `layout` replaces an entry's layout (`null` removes it, absent keeps it), and every entry the " +
            "request does not name keeps its place and fields. An entry that changes a stored card's layout lists in " +
            "`from` where its editor may find the card (`null`: no layout); a card found anywhere else but the new " +
            "place is a conflict, and nothing of that entry is written. A card both edited and deleted, or named twice, a `key` on a stored one, or a new one without it, is a " +
            "400. Without a page only a save with `firstPage: true` makes one, from an editor that `GET` told `noPage`; any " +
            "other entry but a delete is then a conflict, as a new card with `firstPage` is once there is a page. " +
            "Empty text is refused and omitted. A missing card is a conflict and is not created. Every entry " +
            "carries the draft's index, and a new card's rkey stays empty until saved. A " +
            "commit that may have landed (a timeout, a server error, an unreadable answer) is reported as conflicts, so the editor " +
            "reloads rather than creating cards twice; when a new card's `key` is then read and holds no card, none of " +
            "it landed, and it is reported as unsaved. The commit is not retried. Incomplete audience publication " +
            "preserves the saved keys and CIDs and sets `stopped: pds_unreachable`; retry from those identities.",
          tags: ["page"],
        },
      },
      async ({ session, body, status }) =>
        audiences.run(session.did, async () => {
          if (!namesEachCardOnce(body.documents)) return status(400, problem(400, "invalid_request"));
          // A card the member deletes is gone for everyone else from here on, whatever the PDS answers and when.
          const deletes = await holdDeletes({ ...moves.stores, narrowings }, session.did, body.documents);
          if (deletes === undefined) return status(503, problem(503, "busy"));
          // Existing content and deletions can revoke readable data; layout-only saves need no withdrawal.
          const changesContent = body.documents.some((document) => document.rkey !== "" && !("place" in document));
          if (!(await (changesContent ? audiences.withdraw : audiences.expect)(session.did))) {
            if (deletes.size === 0) return status(503, problem(503, "pds_unreachable"));
            const unsaved = body.documents.map(({ rkey }, index) => ({ rkey, index }));
            const undeleted = unsaved.filter(({ rkey }) => deletes.has(rkey)).map((each) => ({ ...each, again: true }));
            const nothing = { saved: [], deleted: [], conflicts: [], refused: [] };
            return { ...nothing, unsaved, undeleted, stopped: "pds_unreachable" as const };
          }
          const asked = new Set(deletes.keys());
          const result = await saveOwnedPages(
            {
              public: cards,
              private: privateCards,
              narrowings,
              moveInside: async (did, rkey, cid) => {
                // The page job ends the change once the audiences have it too.
                await pageChanges.enqueue(did);
                return moveInside(moves, did, rkey, cid);
              },
              readPicture: async (...asked) => {
                const file = await moves.files.read(...asked);
                return file === "unfit" ? undefined : file;
              },
            },
            session.did,
            body.documents,
            new Date().toISOString(),
            images,
            {
              public: textScreens({ author: session.did, repo: session.did }),
              private: textScreens({ author: session.did, space: "the author's personal space" }),
            },
            deletes,
            body.firstPage === true,
          );
          // A card deleted while it was being moved out of the public repo leaves nothing there.
          for (const { rkey } of result.deleted) if (!(await dropLeftCopy(moves, session.did, rkey))) break;
          // A commit without an answer may still land, with a card the member drops now: the page job ends that.
          if (
            result.unsaved.length + result.conflicts.length > 0 &&
            (await narrowings.sentOn(session.did)) !== undefined
          )
            await pageChanges.enqueue(session.did);
          const published = await audiences.publish(session.did);
          for (const { rkey } of result.deleted) asked.delete(rkey);
          const left = asked.size === 0 ? [] : await narrowings.of(session.did);
          const undeleted = body.documents.flatMap(({ rkey }, index) => {
            const change = asked.has(rkey) ? heldFor(left, rkey) : undefined;
            // `settling`: there is no card any more, or never was one.
            return change?.deletes === true && change.state !== "settling"
              ? [{ rkey, index, again: change.state === "moving" }]
              : [];
          });
          return {
            ...savedBody(published ? result : { ...result, stopped: result.stopped ?? "pds_unreachable" }),
            ...(undeleted.length === 0 ? {} : { undeleted }),
            ...(await audiences.picturesLeft(session.did)),
          };
        }),
    )
    .get(
      "/me/page",
      {
        authz: { resource: "profile", action: "read", whileInactive: "own page" },
        response: {
          200: PageBody,
          401: PageRefused[401],
          403: PageRefused[403],
          502: ReadFailed,
          503: PageRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "Who sees the caller's profile",
          description:
            "Read from the caller's main page, their `sh.unset.actor.page/self` record. No page, or no " +
            "`visibility` on it, is `public`; a level this version does not know is `owner-only`. While a change to " +
            "fewer people is `unfinished`, the level it asked for. `undecided` counts the cards that wait for the " +
            "caller's choice while the public repo still has a copy of them.",
          tags: ["page"],
        },
      },
      async ({ session, status }) => {
        const result = await pages.get(session.did);
        if (result.ok) {
          const undecided = await undecidedCards(moves, session.did);
          return {
            visibility: result.visibility,
            ...(undecided === 0 ? {} : { undecided }),
            ...(result.chosen === undefined ? {} : { chosen: result.chosen }),
            ...(result.unfinished === undefined ? {} : { unfinished: result.unfinished }),
            ...(result.putBack === undefined ? {} : { putBack: result.putBack }),
          };
        }
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .patch(
      "/me/page",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: PageEditBody,
        response: {
          200: PageBody,
          401: PageRefused[401],
          403: PageRefused[403],
          409: WriteConflict,
          502: WriteFailed,
          503: LevelRefused,
          ...ALWAYS,
          // After ALWAYS: the same `invalid_request` problem, kept with this route's name.
          400: BadBody,
        },
        detail: {
          summary: "Choose who sees the caller's profile",
          description:
            "Sets `visibility` on the caller's main page, keeping its cards and every other field, with a " +
            "compare-and-swap on the CID it read (`conflict` when it changed in between), and records the level " +
            "with the authorizer. A change to fewer people is recorded first and holds everyone else from then on; " +
            "when a later step fails, or the caller's PDS does not answer, the answer is `unfinished` and the server " +
            "goes on with it. `undecided` counts the cards the server does not go on with, as only the caller can say " +
            "which copy to keep or who sees it: until then the public repo still has one. It holds without waiting for another change to the page that is under way, which stops. " +
            "The answer comes within about 22 seconds, however long the change takes; `outcome_unknown` when it could not be " +
            "told by then what holds. `conflict` also says that a later " +
            "choice of the caller's is what holds. One to more people is refused while the PDS does not answer (503), and " +
            "reaches the authorizer last; `authorization_unavailable` then means trying again. `late` says that it is " +
            "saved and the copies for the audiences are not published yet; the server does that later. Unset answers the profile's cards only to the callers the level allows " +
            "(`GET /users/:actor/profile`); the page record itself stays public on the network, so the level is a " +
            "request to other apps.",
          tags: ["page"],
        },
      },
      async ({ session, body, status }) => {
        const { did } = session;
        const change = async () => {
          const result = await pages.set(did, body.visibility, audiences.withdraw);
          if (result.ok) {
            // The page's level bounds every card's: cards it now makes private, or public again, move to match.
            const mayOpen = async () => (await isActiveMember(authorizer, session)) === "allow";
            const { unmoved: stuck, moved, waiting } = await rehomeCards(moves, did, new Set(), mayOpen);
            const unmoved = stuck + waiting;
            const published = await audiences.publish(did);
            const { narrowing } = result;
            if (published)
              await landed(narrowings, did, [
                ...moved,
                ...(narrowing !== undefined && unmoved === 0 ? [narrowing] : []),
              ]);
            const unfinished = narrowing !== undefined && (unmoved > 0 || !published);
            const late = !published && !unfinished;
            if (late && !(await audiences.expect(did))) return status(503, problem(503, "pds_unreachable"));
            if (unmoved > 0 || !published) await pageChanges.enqueue(did);
            const undecided = await undecidedCards(moves, did);
            return {
              visibility: result.visibility,
              ...(unmoved === 0 ? {} : { unmoved }),
              ...(undecided === 0 ? {} : { undecided }),
              ...(unfinished ? { unfinished: "moving" as const } : {}),
              ...(late ? { late } : {}),
              ...(await audiences.picturesLeft(did)),
            };
          }
          const { reason } = result;
          if (result.narrowing !== undefined && !NEEDS_SIGN_IN.has(reason)) {
            await pageChanges.enqueue(did);
            return { visibility: result.narrowing.level, unfinished: "moving" as const };
          }
          switch (reason) {
            case "session_ended":
              return status(401, problem(401, reason));
            case "scope_missing":
              return status(403, problem(403, reason));
            // As for someone who was so when they asked.
            case "inactive":
              return status(403, problem(403, "forbidden"));
            case "conflict":
              return status(409, problem(409, reason));
            case "failed":
              return status(502, problem(502, reason));
            case "pds_unreachable":
            case "authorization_unavailable":
              return status(503, problem(503, reason));
            default:
              return unreachable(reason);
          }
        };
        // What is left is the page job's: to write the choice, to move the cards, or to write the level from before back.
        const chosen = await audiences.choose(did, body.visibility, change, () => pageChanges.enqueue(did));
        switch (chosen.kind) {
          case "done":
            return chosen.value;
          case "held":
            return { visibility: body.visibility, unfinished: "moving" as const };
          case "opened":
            // A card with a change of its own can need the member's choice, so it is never only late.
            return {
              visibility: body.visibility,
              ...(chosen.waiting > 0 ? { unmoved: chosen.waiting } : { late: true as const }),
            };
          case "replaced":
            return status(409, problem(409, "conflict"));
          case "stopped":
            return status(503, problem(503, "pds_unreachable"));
          case "unknown":
            return status(503, problem(503, "outcome_unknown"));
          default:
            return unreachable(chosen);
        }
      },
    )
    .get(
      "/me/pictures",
      {
        authz: { resource: "profile", action: "read", whileInactive: "own page" },
        response: {
          200: PicturesBody,
          401: PageRefused[401],
          403: PageRefused[403],
          502: ReadFailed,
          503: PageRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The caller's pictures",
          description:
            "The caller's pictures, newest first, read from their PDS: one per file (`file`, its blob CID), with " +
            "its `sh.unset.embed.image` records in their repo (`public`) and personal space (`private`), and the " +
            "cards in either store whose content uses one. A record that breaks the lexicon is left out. `private`:" +
            " none of their public pictures, cards or profile names the file, and all of them were read. `stays`: " +
            "the server cannot make its file private, as the last try `read` it, or as an earlier one did " +
            "(`retried`). A grant without the space permission lists the repo only.",
          tags: ["page"],
        },
      },
      async ({ session }) => {
        const [result, recorded, { unfit, unread }] = await Promise.all([
          listPictures({ public: cards, private: privateCards }, session.did),
          narrowings.of(session.did),
          audiences.lastTry(session.did),
        ]);
        if (!result.ok) return picturesUnread(result.failure);
        return {
          data: result.pictures.map((picture) => {
            const row = heldFor(recorded, pictureRow(picture.file));
            return {
              ...picture,
              records: [...picture.records],
              uses: [...picture.uses],
              ...(unfit.includes(picture.file)
                ? { stays: unread.includes(picture.file) ? ("retried" as const) : ("read" as const) }
                : {}),
              ...(row === undefined
                ? {}
                : { deleting: row.state === "conflict" ? ("asks" as const) : ("again" as const) }),
            };
          }),
        };
      },
    )
    .post(
      "/me/pictures",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: NewPictureBody,
        response: {
          201: NewPictureAnswer,
          401: PageRefused[401],
          403: PageRefused[403],
          404: NewPictureRefused[404],
          409: NewPictureRefused[409],
          502: NewPictureRefused[502],
          503: NewPictureRefused[503],
          ...ALWAYS,
          400: BadBody,
        },
        detail: {
          summary: "Keep a picture in the caller's pictures, privately",
          description:
            "Stores picture draft `draft` (POST /me/images) as an `sh.unset.embed.image` record in the caller's " +
            "personal space, so it is private until a card uses it; the same file already there is answered as it " +
            "is. `image_draft_missing`: the draft expired or is not the caller's. `scope_missing`: the sign-in " +
            "predates the space permission. `conflict`: the space changed meanwhile; try again.",
          tags: ["page"],
        },
      },
      async ({ session, body, status }) => {
        const result = await audiences.run(session.did, () =>
          addPicture(privateCards, images, session.did, body.draft, new Date().toISOString()),
        );
        if (result.ok) return status(201, result.record);
        if ("code" in result) {
          const { code } = result;
          switch (code) {
            case "image_draft_missing":
              return status(404, problem(404, code));
            case "conflict":
              return status(409, problem(409, code));
            case "record_invalid":
              return status(502, problem(502, code));
            case "unconfirmed":
              return status(502, problem(502, "failed"));
            default:
              return unreachable(code);
          }
        }
        const { failure } = result;
        switch (failure) {
          case "session_ended":
            return status(401, problem(401, failure));
          case "scope_missing":
            return status(403, problem(403, failure));
          case "failed":
            return status(502, problem(502, failure));
          case "pds_unreachable":
          case "unavailable":
            return status(503, problem(503, failure));
          default:
            return unreachable(failure);
        }
      },
    )
    .delete(
      "/me/pictures/:file",
      {
        authz: { resource: "profile", action: "update" },
        params: PictureParams,
        query: PictureQuery,
        response: {
          202: PictureHeldBody,
          204: t.Void(),
          401: PageRefused[401],
          403: PageRefused[403],
          404: CardMissing,
          502: ReadFailed,
          503: PageRefused[503],
          ...ALWAYS,
          400: BadBody,
        },
        detail: {
          summary: "Delete one of the caller's pictures, and take it out of every card",
          description:
            "Removes every use of picture `file` (its blob CID) from the caller's cards in both stores (a markdown " +
            "card loses its `![…](at://…)` too), then deletes its records: one commit per store. A picture that is " +
            "the caller's avatar stops being it first. Nobody else is shown the picture from the moment it is asked, " +
            "whatever the PDS does: `records` names the records that hold it, for a PDS that does not answer; " +
            "without it the PDS is read first, and nothing is recorded when that fails. 202: not deleted yet. With " +
            "`again` the server keeps trying; without it, after a refusal, the caller deletes it again or keeps it " +
            "(`POST /me/pictures/:file/keep`). `card_kept`: a card's text names the picture in a form not removed " +
            "here, and nobody else is shown that card meanwhile. `not_found`: no record of that file.",
          tags: ["page"],
        },
      },
      async ({ session: { did }, params: { file }, query, status }) =>
        audiences.run(did, async () => {
          const stores = { public: cards, private: privateCards };
          let keys = query.records?.split(",");
          if (keys === undefined) {
            const listed = await listPictures(stores, did);
            if (!listed.ok) return picturesUnread(listed.failure);
            keys = listed.pictures.find((each) => each.file === file)?.records.map((record) => record.rkey) ?? [];
          }
          const { row, before } = await holdPicture(narrowings, did, file, keys);
          const tried = await tryPicture(
            { stores, narrowings, withdraw: audiences.withdraw, dropAvatar },
            did,
            row,
            "member",
          );
          if (typeof tried === "object" && tried.again) return status(202, tried);
          // The picture's own outcome is certain by now; copies that could not be published come later.
          if (!(await audiences.publish(did)) && !(await audiences.expect(did)))
            return status(503, problem(503, "pds_unreachable"));
          if (typeof tried === "object") return status(202, tried);
          // Deleted by an earlier try, though the caller's page still showed it.
          return tried === "none" && before === undefined
            ? status(404, problem(404, "not_found"))
            : status(204, undefined);
        }),
    )
    .post(
      "/me/pictures/:file/keep",
      {
        authz: { resource: "profile", action: "update" },
        params: PictureParams,
        body: NoBody,
        response: {
          204: t.Void(),
          401: PageRefused[401],
          403: PageRefused[403],
          404: CardMissing,
          503: PageRefused[503],
          ...ALWAYS,
          400: BadBody,
        },
        detail: {
          summary: "Keep a picture whose deletion is not done",
          description:
            "Ends the deletion of picture `file` that `DELETE /me/pictures/:file` answered 202 to: the cards that " +
            "still hold it show it again, to whoever sees them. A store it was already deleted from stays without " +
            "it. `not_found`: no deletion of it is waiting.",
          tags: ["page"],
        },
      },
      async ({ session, params, status }) =>
        audiences.run(session.did, async () => {
          const { did } = session;
          // The audiences' copies were made without it: owed before it is shown again, so they get it whatever stops this.
          if (!(await audiences.expect(did))) return status(503, problem(503, "pds_unreachable"));
          if (!(await keepPicture(narrowings, did, params.file))) return status(404, problem(404, "not_found"));
          if (!(await audiences.publish(did)) && !(await audiences.expect(did)))
            return status(503, problem(503, "pds_unreachable"));
          return status(204, undefined);
        }),
    );
}
