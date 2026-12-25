// A member's new picture: `POST /me/images` makes a draft the next save can publish to their PDS, and
// `GET /users/:actor/images/...` serves a library image from its owner's PDS, only for a member, or from a
// community's tab on unset's group host.
import { inReadTime, READ_MS } from "../../shared/change-time.ts";
import { Elysia, t } from "elysia";
import { authz, isActiveMember } from "../../shared/http/route-guards.ts";
import type { Authorizer } from "../../shared/authz/index.ts";
import { type Did, parseDid } from "../../shared/identity/index.ts";
import { showsImage } from "../../shared/documents/public-page.ts";
import { type Narrowings, pictureFile } from "../../shared/documents/narrowing.ts";
import type { ImageUploads } from "./upload.ts";
import { ALWAYS, problem } from "../../shared/http/problem.ts";
import type { UploadPlaces } from "../../shared/http/upload-places.ts";
import { unreachable } from "../../utils/unreachable.ts";
import { isIP } from "node:net";
import { deviceLabel } from "../../utils/device-label.ts";
import type { UploadContext } from "./safety.ts";
import type {
  CommunityAvatarsPort,
  CommunityImagesPort,
  LibraryImagesPort,
  PagePictureScreen,
  PictureAt,
  PictureServersPort,
  PrivateImagesPort,
} from "./contracts.ts";
import type { OwnerPage, PublicProfilesPort, VisibleCardsPort } from "../profile/contracts.ts";
import type { SessionsPort } from "../session/contracts.ts";
import type { TrustPort } from "../account/trust/contracts.ts";
import {
  AvatarParams,
  AvatarQuery,
  DraftBody,
  LibraryDraftBody,
  LibraryImageParams,
  LibraryImageRefused,
  MAX_UPLOAD_BYTES,
  UploadRefused,
} from "./model.ts";

export type ImageDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly images: ImageUploads;
  readonly libraryImages: LibraryImagesPort;
  readonly privateImages: PrivateImagesPort;
  readonly screenPicture: PagePictureScreen;
  /** Undefined when unset has no group host. */
  readonly communityImages?: CommunityImagesPort | undefined;
  /** Undefined when unset has no group host. */
  readonly communityAvatars?: CommunityAvatarsPort | undefined;
  readonly authorizer: Authorizer;
  readonly publicProfiles: PublicProfilesPort;
  readonly visibleCards: VisibleCardsPort;
  readonly narrowings: Pick<Narrowings, "of">;
  readonly pictureServers: PictureServersPort;
  readonly trust: Pick<TrustPort, "allow" | "refund">;
  readonly uploadPlaces: UploadPlaces;
  /** READ_MS unless a test is in a hurry. */
  readonly readMs?: number;
};

const USER_AGENT_MAX = 512;

/**
 * What web passed on about the member's request: their address (`client-address`) and the browser and system name
 * from their user agent, never the agent itself. Only web reaches this listener, over mutual TLS.
 */
function uploadContext(headers: Headers): UploadContext {
  const address = headers.get("client-address") ?? "";
  const agent = headers.get("user-agent") ?? undefined;
  return {
    at: new Date(),
    ...(isIP(address) === 0 ? {} : { address }),
    ...(agent === undefined || agent.length > USER_AGENT_MAX ? {} : { device: deviceLabel(agent) }),
  };
}

export function plugin({
  sessions,
  images,
  libraryImages,
  privateImages,
  screenPicture,
  communityImages,
  communityAvatars,
  authorizer,
  publicProfiles,
  visibleCards,
  narrowings,
  pictureServers,
  trust,
  uploadPlaces,
  readMs = READ_MS,
}: ImageDeps) {
  /** Whose picture is asked for, `unrecorded` for a member of `once_active`: `unavailable` when the database cannot tell. */
  const ownerFor = async (
    actor: string,
    headers: Headers,
  ): Promise<"member" | "unrecorded" | "refused" | "unknown" | "unavailable"> => {
    const did = parseDid(actor);
    if (did === null) return "unknown";
    try {
      const may = await pictureServers.mayAsk(did);
      switch (may) {
        case "yes":
          return "member";
        case "once_active":
        case "owner_only":
          if ((await sessions.current(headers))?.did === did) return "member";
          return may === "once_active" ? "unrecorded" : "refused";
        case "never":
          return "refused";
        case "unknown":
          return may;
        default:
          return unreachable(may);
      }
    } catch {
      return "unavailable";
    }
  };
  /**
   * Why a member's picture is not read, going by whether their host serves them: known here of a `member`, and else said
   * by the host, which is asked unless the page just read did (`hostSaid`). As their profile, which is not shown then either.
   */
  const notServed = async (
    standing: "member" | "unrecorded",
    owner: Did,
    hostSaid?: "active" | "nothing",
  ): Promise<"not_found" | "unavailable" | undefined> => {
    if (standing === "member" || hostSaid === "active") return undefined;
    const served = hostSaid === "nothing" ? "unknown" : await publicProfiles.servedByHost(owner);
    if (served === "yes") return undefined;
    return served === "no" ? "not_found" : "unavailable";
  };
  /**
   * Whether `viewer` may have this version of `owner`'s picture: the owner always, anyone else only with a card they
   * are shown that names it, on the `page` answered, and from the `store` that card is in: the public repo, or the
   * owner's personal space. The repo can hold a picture no card shows any more, and is no reason to serve it.
   */
  const pictureShown = async (
    standing: "member" | "unrecorded",
    viewer: Did | null,
    owner: Did,
    rkey: string,
    cid: string,
  ): Promise<
    | { readonly page: OwnerPage; readonly store: "public" | "private"; readonly reader?: Did | undefined }
    | "no"
    | "unavailable"
  > => {
    const page = await publicProfiles.read(owner);
    if (!page.ok) return page.reason === "not_found" || page.reason === "no_profile" ? "no" : "unavailable";
    const refused = await notServed(standing, owner, page.hostSaid);
    if (refused !== undefined) return refused === "not_found" ? "no" : refused;
    // What a visitor is shown everyone is, so most pictures need no question about the viewer.
    const open = await visibleCards.seen(null, owner, page);
    if (open.ok && showsImage(open.cards, owner, rkey, cid)) return { page, store: "public" };
    const seen = viewer === null ? open : await visibleCards.seen(viewer, owner, page);
    if (!seen.ok) return "unavailable";
    if (!showsImage(seen.cards, owner, rkey, cid)) return "no";
    const inRepo = seen.cards.filter((card) => page.cards.includes(card));
    return { page, store: showsImage(inRepo, owner, rkey, cid) ? "public" : "private", reader: seen.reader };
  };
  /** A file that was read, once the known-abuse screen cleared it. */
  const screened = async (
    file: Awaited<ReturnType<LibraryImagesPort["read"]>>,
    at: PictureAt,
  ): ReturnType<LibraryImagesPort["read"]> => {
    if (!file.ok) return file;
    const shown = await screenPicture(file.bytes, at);
    return shown.ok ? { ...file, bytes: shown.bytes } : shown;
  };
  /** The file as `viewer` may have it once it is read; asked `again` when fewer people may see the page by then. */
  const memberPicture = async (
    standing: "member" | "unrecorded",
    viewer: Did | null,
    owner: Did,
    rkey: string,
    cid: string,
    again = true,
  ): ReturnType<LibraryImagesPort["read"]> => {
    const shown =
      viewer === owner
        ? "own"
        : await pictureShown(standing, viewer, owner, rkey, cid).catch(() => "unavailable" as const);
    if (shown === "unavailable") return { ok: false, reason: "unavailable" };
    if (shown === "no") return { ok: false, reason: "not_found" };
    if (shown === "own") {
      // Their library, where a picture may be on no card: the repo, then their personal space.
      const open = await libraryImages.read(owner, rkey, cid);
      if (open.ok) return screened(open, { store: "repo", owner, rkey, cid });
      if (open.reason !== "not_found") return open;
      return screened(await privateImages.read(owner, rkey, cid, owner), { store: "space", owner, rkey, cid });
    }
    // Never the other store: what a card for fewer people names is not looked up in the repo everyone reads.
    if (shown.store === "private" && viewer === null) return { ok: false, reason: "not_found" };
    const file =
      shown.store === "private" && viewer !== null
        ? await screened(await privateImages.read(owner, rkey, cid, viewer), { store: "space", owner, rkey, cid })
        : await screened(await libraryImages.read(owner, rkey, cid), { store: "repo", owner, rkey, cid });
    // Also when the file did not come: an outage is said only to someone who may still have the picture.
    const narrowed = await visibleCards.narrowedSince(owner, shown.page, shown.reader);
    if (narrowed === "no") return file;
    return narrowed === "yes" && again
      ? memberPicture(standing, viewer, owner, rkey, cid, false)
      : { ok: false, reason: "unavailable" };
  };
  /**
   * A member's avatar, and `not_found` for one they deleted. What says so is asked before the file is read and
   * again after it, as is whether the account still stands: a deletion asked for meanwhile, or a move to a server the index
   * does not hear of, starts this over once.
   */
  const memberAvatar = async (
    standing: "member" | "unrecorded",
    owner: Did,
    cid: string | undefined,
    headers: Headers,
    again = true,
  ): ReturnType<LibraryImagesPort["readAvatar"]> => {
    const deletions = async () =>
      (await narrowings.of(owner).catch(() => null))?.filter((row) => pictureFile(row) !== undefined);
    const known = await deletions();
    if (known === undefined) return { ok: false, reason: "unavailable" };
    let named = cid;
    let hostSaid: "active" | "nothing" | undefined;
    if (known.some((row) => cid === undefined || pictureFile(row) === cid)) {
      // Read as anyone else is shown it: with no avatar when that picture was deleted, unless it was chosen again since,
      // and else the one named there. The server's own profile can still name the deleted one, or name it again after it
      // was put back to an earlier state.
      const page = await publicProfiles.read(owner);
      if (!page.ok) return { ok: false, reason: page.reason === "not_found" ? "not_found" : "unavailable" };
      hostSaid = page.hostSaid;
      const shown = page.profile.avatar;
      if (shown === undefined || (cid !== undefined && shown !== cid)) return { ok: false, reason: "not_found" };
      named = page.profile.avatar;
    }
    const refused = await notServed(standing, owner, hostSaid);
    if (refused !== undefined) return { ok: false, reason: refused };
    const file = await libraryImages.readAvatar(owner, named);
    if (!file.ok) return file;
    // The changes first: deleting the account removes them, and its standing, read after, says why.
    const now = await deletions();
    const since = await ownerFor(owner, headers);
    if (now === undefined || since === "unavailable") return { ok: false, reason: "unavailable" };
    if (since !== "member" && since !== "unrecorded") return { ok: false, reason: "not_found" };
    // Their account moved meanwhile, so the server it is on now is asked whether it serves them, and for the file.
    const isMoved = standing === "member" && since === "unrecorded";
    if (!isMoved && now.every((row) => known.some((each) => each.version === row.version))) return file;
    return again ? memberAvatar(since, owner, cid, headers, false) : { ok: false, reason: "unavailable" };
  };
  // A copy of the headers: the session read for these very ones is kept, and would answer as it was.
  const stillSignedIn = (did: Did, headers: Headers) => async () =>
    (await sessions.current(new Headers(headers)))?.did === did;
  return new Elysia({ name: "images" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/users/:actor/images/:rkey/:cid",
      {
        // Open to visitors: the handler answers only with a card the caller is shown.
        public: true,
        params: LibraryImageParams,
        response: {
          200: t.ArrayBuffer(),
          403: LibraryImageRefused[403],
          404: LibraryImageRefused[404],
          502: LibraryImageRefused[502],
          503: LibraryImageRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "A library image's file, for any reader",
          description:
            "The WebP file of `actor`'s `sh.unset.embed.image` record `rkey` at version `cid`, as a card's image use " +
            "names it (`application/octet-stream`). Read from the owner's PDS with no session, and answered only " +
            "when it is WebP by its own bytes, at most 1,500,000 bytes, and the very file the record's blob CID " +
            "names, so it never changes for that address. `actor` is the owner's DID; a handle is not taken, and a DID that is no member's is `not_found` with nothing fetched, unless it is a community on unset's group host: then the picture comes from its Public tab for anyone, or its Members tab for a signed-in caller the host lets read it, as the host serves it (org.atgrp.internal.getSpaceBlob). A member's picture is answered only to its owner, or with a card of the owner's that the caller is shown and that names this version, wherever the picture is kept; one kept outside the repo also needs a signed-in caller. `not_found`: no such DID, record, version or file, no such card for the caller, or the picture check or the known-abuse screen refused it. " +
            "`scope_missing`: the caller may have this picture of a community's, but their sign-in does not let unset.sh ask the group host for its file, so they sign in again; anyone who may not have it is told `not_found`. " +
            "`failed`: the PDS answered something else. `pds_unreachable`: the PDS or the DID's document could not " +
            "be read, who may see the owner's cards could not be told, no picture check is mounted or answered (modules/image/served.ts), or the picture was not screened yet and will be soon (modules/image/page-pictures.ts).",
          tags: ["images"],
        },
      },
      async ({ params, request, set, status }) =>
        inReadTime(
          async () => {
            const owner = await ownerFor(params.actor, request.headers);
            if (owner === "unavailable") return status(503, problem(503, "pds_unreachable"));
            if (owner === "refused") return status(404, problem(404, "not_found"));
            let result: Awaited<ReturnType<CommunityImagesPort>>;
            if (owner === "unknown") {
              // Not a member: a community unset's group host keeps, whose host decides who reads each tab.
              const group = parseDid(params.actor);
              if (communityImages === undefined || group === null) return status(404, problem(404, "not_found"));
              const session = await sessions.current(request.headers);
              const member = session === null ? "deny" : await isActiveMember(authorizer, session);
              if (member === "unavailable") return status(503, problem(503, "pds_unreachable"));
              const viewer = member === "allow" ? session?.did : undefined;
              const { rkey, cid } = params;
              result = await communityImages(group, rkey, cid, viewer, (file) =>
                screened(file, { store: "tab", owner: group, rkey, cid, viewer }),
              );
            } else {
              const viewer = (await sessions.current(request.headers))?.did ?? null;
              result = await memberPicture(owner, viewer, params.actor as Did, params.rkey, params.cid);
            }
            if (result.ok) {
              set.headers["content-type"] = "application/octet-stream";
              return result.bytes.slice().buffer;
            }
            const { reason } = result;
            switch (reason) {
              case "scope_missing":
                return status(403, problem(403, reason));
              case "not_found":
                return status(404, problem(404, reason));
              case "failed":
                return status(502, problem(502, reason));
              case "unavailable":
                return status(503, problem(503, "pds_unreachable"));
              default:
                return unreachable(reason);
            }
          },
          () => status(503, problem(503, "pds_unreachable")),
          readMs,
        ),
    )
    .get(
      "/users/:actor/avatar",
      {
        // The avatar is part of the public profile record, as its name is.
        public: true,
        params: AvatarParams,
        query: AvatarQuery,
        response: {
          200: t.ArrayBuffer(),
          404: LibraryImageRefused[404],
          502: LibraryImageRefused[502],
          503: LibraryImageRefused[503],
          ...ALWAYS,
        },
        detail: {
          summary: "The picture an account chose as its avatar, for any reader",
          description:
            "The file `actor`'s `sh.unset.actor.profile` names as its avatar when it is not the generated avatar, " +
            "as WebP (`application/octet-stream`), and only when its blob CID is `cid` if the query names one. Read " +
            "from the owner's PDS with no session, and answered only when it is at most 1,500,000 bytes and the very " +
            "file its CID names; a PNG or JPEG is re-encoded to WebP by the image worker, and any file passes the known-abuse screen." +
            " `actor` is the owner's DID. A DID unset.sh does not know as a member is asked of its group host as a community, whose about record (org.atgrp.about) names the avatar, served from its meta space (org.atgrp.internal.getSpaceBlob) up to 2,000,000 bytes. `not_found`: no such DID or profile, an account unset.sh does not know and no community either, no " +
            "chosen picture, or another one than `cid`, or the member deleted it, or their server says it does not serve the account, or the picture check refused it. `failed`: the " +
            "PDS answered something else. `pds_unreachable`: the PDS or the DID's document could not be read, the PDS did not say whether it serves an account whose state is not known here, or no " +
            "picture check is mounted or answered (modules/image/served.ts).",
          tags: ["images"],
        },
      },
      async ({ params, query, request, set, status }) => {
        const owner = await ownerFor(params.actor, request.headers);
        if (owner === "unavailable") return status(503, problem(503, "pds_unreachable"));
        if (owner === "refused") return status(404, problem(404, "not_found"));
        let result: Awaited<ReturnType<LibraryImagesPort["readAvatar"]>>;
        if (owner === "unknown") {
          // Not a member: a community unset's group host keeps, whose about record names its avatar.
          const group = parseDid(params.actor);
          if (communityAvatars === undefined || group === null) return status(404, problem(404, "not_found"));
          result = await communityAvatars(group, query.cid);
        } else result = await memberAvatar(owner, params.actor as Did, query.cid, request.headers);
        if (result.ok) {
          set.headers["content-type"] = "application/octet-stream";
          return result.bytes.slice().buffer;
        }
        const { reason } = result;
        switch (reason) {
          case "not_found":
            return status(404, problem(404, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "unavailable":
            return status(503, problem(503, "pds_unreachable"));
          default:
            return unreachable(reason);
        }
      },
    )
    .post(
      "/me/images",
      {
        authz: { resource: "profile", action: "update" },
        // Read below, once the caller is known and has a place, so nobody else's bytes are taken in.
        parse: "none",
        response: {
          201: DraftBody,
          401: UploadRefused[401],
          403: UploadRefused[403],
          413: UploadRefused[413],
          429: UploadRefused[429],
          503: UploadRefused[503],
          ...ALWAYS,
          422: UploadRefused[422],
        },
        detail: {
          summary: "Upload a picture for the caller's cards",
          description:
            "The body is the picture's bytes (`application/octet-stream`), up to 30,000,000 bytes: JPEG, PNG, WebP " +
            "or AVIF, one frame, at most 70 megapixels and 12,000 px a side. The image worker turns it upright, fits " +
            "it inside 2560 px, converts it to sRGB and writes a WebP of at most 1,500,000 bytes with no metadata. " +
            "The answer is a draft `{id, width, height}` that only the caller can use, for a day; a save that names " +
            "it publishes it to the caller's PDS. Nothing reaches the PDS here. `no_session`: also when the session " +
            "ended while the picture was converted, and then no draft is kept. `uploads_off`: this deployment takes " +
            "no uploads (no picture check or known-abuse screen is mounted). `refused`: a check refused it. `unsupported`, `animated`, " +
            "`too_large`, `unreadable`, `too_detailed`: the picture's refusal. `too_many`: the day's 50 drafts are " +
            "used; `new_member_limit`: a new member used today's uploads (GET /me/trust). `busy`: a picture is already " +
            "under way for the caller, this process has as many as it takes at once, or the worker is full; try again. " +
            "`invalid_request`: no picture was sent, or it did not arrive in time.",
          tags: ["images"],
          requestBody: {
            required: true,
            content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
          },
        },
      },
      async ({ session, request, status }) => {
        if (!images.open) return status(403, problem(403, "uploads_off"));
        const at = new Date();
        let charged = false;
        const taken = await uploadPlaces.take(
          session.did,
          request,
          MAX_UPLOAD_BYTES,
          async () => {
            const allowed = await trust.allow(session.did, "upload", at);
            charged = allowed === "charged";
            if (allowed === "limited") return "new_member_limit" as const;
            return allowed === "unavailable" ? ("trust_unavailable" as const) : undefined;
          },
          async (picture) => {
            if (picture.byteLength === 0) return "empty";
            const result = await images.upload(
              session.did,
              picture,
              uploadContext(request.headers),
              stillSignedIn(session.did, request.headers),
            );
            return result.ok ? result.draft : result.code;
          },
        );
        // No picture was judged: it never came whole, or found no room. A check's refusal stays charged.
        const blameless =
          !taken.ok || ["empty", "busy", "unavailable", "too_many"].some((code) => code === taken.value);
        if (charged && blameless) await trust.refund(session.did, "upload", at);
        if (!taken.ok) {
          switch (taken.reason) {
            case "busy":
              return status(503, problem(503, "busy"));
            case "too_large":
              return status(413, problem(413, "payload_too_large"));
            case "incomplete":
              return status(400, problem(400, "invalid_request"));
            default:
              return unreachable(taken.reason);
          }
        }
        const answer = taken.value;
        if (typeof answer !== "string") return status(201, { ...answer });
        switch (answer) {
          case "empty":
            return status(422, problem(422, "invalid_request"));
          case "no_session":
            return status(401, problem(401, answer));
          case "uploads_off":
            return status(403, problem(403, answer));
          case "too_large":
            return status(413, problem(413, answer));
          case "refused":
          case "unsupported":
          case "animated":
          case "unreadable":
          case "too_detailed":
            return status(422, problem(422, answer));
          case "too_many":
          case "new_member_limit":
            return status(429, problem(429, answer));
          case "busy":
          case "unavailable":
          case "trust_unavailable":
            return status(503, problem(503, answer));
          default:
            return unreachable(answer);
        }
      },
    )
    .post(
      "/me/images/from-library",
      {
        authz: { resource: "profile", action: "update" },
        parse: "json",
        body: LibraryDraftBody,
        response: {
          201: DraftBody,
          401: UploadRefused[401],
          403: UploadRefused[403],
          404: LibraryImageRefused[404],
          429: UploadRefused[429],
          503: UploadRefused[503],
          ...ALWAYS,
          422: UploadRefused[422],
        },
        detail: {
          summary: "A draft of one of the caller's own pictures, for a card",
          description:
            "Reads the caller's `sh.unset.embed.image` record `rkey` at version `cid` from their repo, or else their " +
            "personal space, and keeps its WebP file as a draft (as POST /me/images answers one), checked again. A file " +
            "with no metadata is not converted, so a save stores the very same file and reuses the store's record of " +
            "it; one with metadata, or not a WebP, is converted as an upload is. " +
            "`not_found`: no such record of the caller's, or the picture check refused it. `refused`: the check " +
            "refused it now. `no_session`, `uploads_off`, `too_many`, `busy`, `unavailable`: as for an upload, which takes " +
            "the caller's same one place.",
          tags: ["images"],
        },
      },
      async ({ session, body, request, status }) => {
        const taken = await uploadPlaces.reuse(
          session.did,
          request.signal,
          async () => {
            let read: Awaited<ReturnType<LibraryImagesPort["read"]>> = await libraryImages.read(
              session.did,
              body.rkey,
              body.cid,
            );
            if (!read.ok && read.reason === "not_found")
              read = await privateImages.read(session.did, body.rkey, body.cid, session.did);
            if (!read.ok) return { ok: false, answer: read.reason === "not_found" ? "not_found" : "unavailable" };
            if (read.pixels === undefined) return { ok: false, answer: "unavailable" };
            return { ok: true, picture: { webp: read.bytes, ...read.pixels } };
          },
          async (picture) => {
            const result = await images.reuse(
              session.did,
              picture,
              uploadContext(request.headers),
              stillSignedIn(session.did, request.headers),
            );
            return result.ok ? result.draft : result.code;
          },
        );
        if (!taken.ok) {
          return taken.reason === "busy"
            ? status(503, problem(503, "busy"))
            : status(400, problem(400, "invalid_request"));
        }
        const answer = taken.value;
        if (typeof answer !== "string") return status(201, { ...answer });
        switch (answer) {
          case "not_found":
            return status(404, problem(404, answer));
          case "no_session":
            return status(401, problem(401, answer));
          case "uploads_off":
            return status(403, problem(403, answer));
          case "refused":
          case "unsupported":
          case "animated":
          case "unreadable":
          case "too_detailed":
            return status(422, problem(422, answer));
          case "too_many":
            return status(429, problem(429, answer));
          case "too_large":
            return status(422, problem(422, "unsupported"));
          case "busy":
          case "unavailable":
            return status(503, problem(503, answer));
          default:
            return unreachable(answer);
        }
      },
    );
}
