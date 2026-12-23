import { AppError, type ErrorCode } from "../../errors/index.ts";
import type { Accounts, UploadOrigin } from "../accounts/index.ts";
import type { Api, BackendClient } from "./client.ts";
import { call, type CodesOf, mapped } from "./responses.ts";

type PictureMethods =
  | "libraryImage"
  | "avatarImage"
  | "pictures"
  | "addPicture"
  | "deletePicture"
  | "keepPicture"
  | "libraryDraft"
  | "uploadImage";

type LibraryImageCodes = CodesOf<
  Api["users"][":actor"]["images"][":rkey"][":cid"]["get"] | Api["users"][":actor"]["avatar"]["get"]
>;
type PictureCodes = CodesOf<
  | Api["me"]["pictures"]["get"]
  | Api["me"]["pictures"]["post"]
  | Api["me"]["pictures"][":file"]["delete"]
  | Api["me"]["pictures"][":file"]["keep"]["post"]
>;
type LibraryDraftCodes = CodesOf<Api["me"]["images"]["from-library"]["post"]>;
type ImageCodes = CodesOf<Api["me"]["images"]["post"]>;
type ImageAnswer = Api["me"]["images"]["post"]["response"][201];

const LIBRARY_IMAGE = {
  not_found: "http.not_found",
  pds_unreachable: "service.unavailable",
  failed: "service.unavailable",
  invalid_request: "http.not_found",
} as const satisfies Record<LibraryImageCodes, ErrorCode>;
const PICTURES = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  scope_missing: "profile.sign_in_again",
  forbidden: "profile.forbidden",
  authorization_unavailable: "service.unavailable",
  busy: "page.busy",
  pds_unreachable: "pictures.unavailable",
  failed: "pictures.unavailable",
  not_found: "pictures.not_found",
  conflict: "pictures.changed",
  record_invalid: "pictures.unavailable",
  // A picture draft expired before it was kept: add it again.
  image_draft_missing: "picture.unavailable",
  unavailable: "pictures.unavailable",
  invalid_request: "pictures.not_found",
} as const satisfies Record<PictureCodes, ErrorCode>;
const LIBRARY_DRAFT = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  forbidden: "picture.forbidden",
  authorization_unavailable: "picture.unavailable",
  uploads_off: "picture.off",
  invalid_request: "pictures.not_found",
  not_found: "pictures.not_found",
  unsupported: "picture.unsupported",
  animated: "picture.animated",
  unreadable: "picture.unreadable",
  too_detailed: "picture.too_detailed",
  refused: "picture.refused",
  too_many: "picture.too_many",
  new_member_limit: "picture.new_member_limit",
  trust_unavailable: "picture.unavailable",
  busy: "picture.busy",
  unavailable: "picture.unavailable",
  failed: "picture.unavailable",
} as const satisfies Record<LibraryDraftCodes, ErrorCode>;
const IMAGES = {
  no_session: "login.session_ended",
  session_ended: "login.session_ended",
  forbidden: "picture.forbidden",
  authorization_unavailable: "picture.unavailable",
  uploads_off: "picture.off",
  payload_too_large: "picture.too_large",
  too_large: "picture.too_large",
  invalid_request: "picture.unsupported",
  unsupported: "picture.unsupported",
  animated: "picture.animated",
  unreadable: "picture.unreadable",
  too_detailed: "picture.too_detailed",
  refused: "picture.refused",
  too_many: "picture.too_many",
  new_member_limit: "picture.new_member_limit",
  trust_unavailable: "picture.unavailable",
  busy: "picture.busy",
  unavailable: "picture.unavailable",
  failed: "picture.unavailable",
} as const satisfies Record<ImageCodes, ErrorCode>;

/** Whether `value` is a draft as POST /me/images answers it (apps/api src/modules/image/model.ts `DraftBody`). */
function isDraft(value: unknown): value is ImageAnswer {
  if (typeof value !== "object" || value === null) return false;
  const { id, width, height } = value as Record<string, unknown>;
  const side = (n: unknown) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 2560;
  return (
    typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) && side(width) && side(height)
  );
}

export function createPictures(client: BackendClient): Pick<Accounts, PictureMethods> {
  const { api, fetcher, url, as } = client;

  return {
    libraryImage: ({ did, rkey, cid }, deadline, token) =>
      call(async () => {
        const result = await api
          .users({ actor: did })
          .images({ rkey })({ cid })
          .get(token === undefined ? { fetch: { signal: deadline } } : as(token, deadline));
        if (result.error) return mapped(result.error, LIBRARY_IMAGE);
        // Backend answers application/octet-stream, which Eden reads as an ArrayBuffer.
        if (!(result.data instanceof ArrayBuffer)) throw new AppError("service.unavailable");
        return { ok: true, bytes: result.data };
      }),

    avatarImage: (did, cid, deadline) =>
      call(async () => {
        const result = await api.users({ actor: did }).avatar.get({
          query: cid === undefined ? {} : { cid },
          fetch: { signal: deadline },
        });
        if (result.error) return mapped(result.error, LIBRARY_IMAGE);
        // Backend answers application/octet-stream, which Eden reads as an ArrayBuffer.
        if (!(result.data instanceof ArrayBuffer)) throw new AppError("service.unavailable");
        return { ok: true, bytes: result.data };
      }),

    pictures: (token, deadline) =>
      call(async () => {
        const result = await api.me.pictures.get(as(token, deadline));
        if (result.error) return mapped(result.error, PICTURES);
        return { ok: true, pictures: result.data.data };
      }),

    addPicture: (token, draft, deadline) =>
      call(async () => {
        const result = await api.me.pictures.post({ draft }, as(token, deadline));
        if (result.error) return mapped(result.error, PICTURES);
        return { ok: true };
      }),

    deletePicture: (token, file, records, deadline) =>
      call(async () => {
        const query = records.length === 0 ? {} : { records: records.join(",") };
        const result = await api.me.pictures({ file }).delete(undefined, { ...as(token, deadline), query });
        if (result.error) return mapped(result.error, PICTURES);
        return result.status === 202 && result.data ? { ok: true, held: result.data } : { ok: true };
      }),

    keepPicture: (token, file, deadline) =>
      call(async () => {
        const result = await api.me.pictures({ file }).keep.post(undefined, as(token, deadline));
        if (result.error) return mapped(result.error, PICTURES);
        return { ok: true };
      }),

    libraryDraft: (token, { rkey, cid }, origin, deadline) =>
      call(async () => {
        const request = as(token, deadline);
        const result = await api.me.images["from-library"].post(
          { rkey, cid },
          { ...request, headers: { ...request.headers, ...originHeaders(origin) } },
        );
        if (result.error) return mapped(result.error, LIBRARY_DRAFT);
        return { ok: true, draft: result.data };
      }),

    // Eden Treaty sends any object body as JSON, so a picture's bytes would reach the API as "{"0":…}". This one call is
    // made with the same fetch, mutual TLS included, and read against the route's own type.
    uploadImage: (token, picture, origin, deadline) =>
      call(async () => {
        const response = await fetcher(`${url.replace(/\/$/, "")}/me/images`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/octet-stream",
            ...originHeaders(origin),
          },
          body: picture,
          signal: deadline,
        });
        const value: unknown = await response.json().catch(() => null);
        if (response.status === 201 && isDraft(value)) {
          return {
            ok: true,
            draft: { id: value.id, width: value.width, height: value.height },
          };
        }
        if (response.ok) throw new AppError("service.unavailable");
        return mapped({ value }, IMAGES);
      }),
  };
}

function originHeaders({ address, userAgent }: UploadOrigin): Record<string, string> {
  return {
    ...(address === undefined ? {} : { "client-address": address }),
    ...(userAgent === undefined ? {} : { "user-agent": userAgent }),
  };
}
