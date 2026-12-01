// A member's new picture: `POST /me/images` turns it into a draft the next save can publish to their PDS
// (domains/image/upload.ts). Adding a picture to one's own page is changing one's profile, so the route asks the
// authorizer about the profile, as the page routes do (agent-kit org-0018, org-0022).
import { Elysia, t } from "elysia";
import { type Authorizer, ownProfile, principalOf } from "../../domains/access/index.ts";
import type { ImageUploads } from "../../domains/image/upload.ts";
import { ALWAYS, problem } from "../../server/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import type { SessionsPort } from "../session/service.ts";
import { DraftBody, MAX_UPLOAD_BYTES, UploadRefused } from "./model.ts";

export type ImageDeps = {
  readonly sessions: Pick<SessionsPort, "current">;
  readonly images: ImageUploads;
  readonly authorizer: Authorizer;
};

export const IMAGE_ACCESS = {
  "POST /me/images": { resource: "profile", action: "update" },
} as const;

export function imageRoutes({ sessions, images, authorizer }: ImageDeps) {
  // One upload per member at a time in this process, so one account cannot hold several 30 MB bodies at once.
  const uploading = new Set<string>();
  return new Elysia({ name: "images" }).post(
    "/me/images",
    {
      parse: "arrayBuffer",
      body: t.ArrayBuffer({ minByteLength: 1, maxByteLength: MAX_UPLOAD_BYTES }),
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
          "it publishes it to the caller's PDS. Nothing reaches the PDS here. `uploads_off`: this deployment takes " +
          "no uploads (only test deployments do until pictures are checked). `unsupported`, `animated`, " +
          "`too_large`, `unreadable`, `too_detailed`: the picture's refusal. `too_many`: the day's 50 drafts are " +
          "used. `busy`: an upload is already running for the caller, or the worker is full; try again.",
        tags: ["images"],
      },
    },
    async ({ request, body, status }) => {
      const session = await sessions.current(request.headers);
      if (session === null) return status(401, problem(401, "no_session"));
      const decision = await authorizer.may(principalOf(session), "update", ownProfile(session.did));
      if (decision === "unavailable") return status(503, problem(503, "authorization_unavailable"));
      if (decision === "deny") return status(403, problem(403, "forbidden"));
      if (!images.open) return status(403, problem(403, "uploads_off"));
      if (uploading.has(session.did)) return status(503, problem(503, "busy"));
      uploading.add(session.did);
      try {
        const result = await images.upload(session.did, new Uint8Array(body));
        if (result.ok) return status(201, { ...result.draft });
        const { code } = result;
        switch (code) {
          case "uploads_off":
            return status(403, problem(403, code));
          case "too_large":
            return status(413, problem(413, code));
          case "unsupported":
          case "animated":
          case "unreadable":
          case "too_detailed":
            return status(422, problem(422, code));
          case "too_many":
            return status(429, problem(429, code));
          case "busy":
          case "unavailable":
            return status(503, problem(503, code));
          default:
            return unreachable(code);
        }
      } finally {
        uploading.delete(session.did);
      }
    },
  );
}
