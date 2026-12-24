// A preview of the article a member is adding to a card: its title, description, day and picture, read once from the
// page by the server, so the member's browser never reaches the other site. A session is all it needs; no resource is
// asked of the authorizer. The address is never logged.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../../shared/http/route-guards.ts";
import { fitsGraphemes, headOf } from "../../../shared/graphemes.ts";
import { createOneEach, createPlaces, type Taken, within } from "../../../shared/http/places.ts";
import { ALWAYS, problem } from "../../../shared/http/problem.ts";
import { unreachable } from "../../../utils/unreachable.ts";
import {
  ARTICLE_DESCRIPTION,
  ARTICLE_PICTURE_ALT,
  ARTICLE_TITLE,
  type LinkPreview,
  type LinkPreviewPort,
} from "./contracts.ts";
import { LinkPreviewAnswer, LinkPreviewBody, LinkPreviewRefused } from "./model.ts";

export type LinkPreviewDeps = AuthzDeps & {
  readonly linkPreview: LinkPreviewPort;
  readonly previewPlaces: PreviewPlaces;
};

/** Previews one API process reads at once. Each may hold a page of 4 MiB and a picture of 10 MiB, in several forms. */
export const PREVIEWS_AT_ONCE = 4;
/** How long a preview waits for a place. */
const PREVIEW_WAIT_MS = 2_000;

export type PreviewPlaces = ReturnType<typeof createPreviewPlaces>;

/** Runs a member's one preview once the API has a place for it, or says why it did not. */
export function createPreviewPlaces(waitMs = PREVIEW_WAIT_MS) {
  const places = createPlaces(PREVIEWS_AT_ONCE, waitMs);
  const alone = createOneEach();
  return <T>(member: string, signal: AbortSignal, work: () => Promise<T>): Promise<Taken<T>> =>
    alone(member, () => within(places, signal, async () => ({ ok: true, value: await work() })));
}

/** `text` cut to `most`, with an ellipsis when it was longer; undefined when nothing of it can be shown. */
export function cut(
  text: string | undefined,
  most: { readonly graphemes: number; readonly units: number },
): string | undefined {
  if (text === undefined || text === "") return undefined;
  if (text.length <= most.units && fitsGraphemes(text, most.graphemes)) return text;
  const head = headOf(text, most.graphemes - 1, most.units - 1).trimEnd();
  return head === "" ? undefined : `${head}…`;
}

function answerOf(preview: LinkPreview) {
  const title = cut(preview.title, ARTICLE_TITLE);
  const description = cut(preview.description, ARTICLE_DESCRIPTION);
  const alt = cut(preview.picture?.alt, ARTICLE_PICTURE_ALT);
  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(preview.publishedAt === undefined ? {} : { publishedAt: preview.publishedAt }),
    ...(preview.picture === undefined
      ? {}
      : {
          picture: {
            type: preview.picture.type,
            data: Buffer.from(preview.picture.bytes).toString("base64"),
            ...(alt === undefined ? {} : { alt }),
          },
        }),
  };
}

export function plugin({ sessions, authorizer, linkPreview, previewPlaces }: LinkPreviewDeps) {
  return new Elysia({ name: "link-previews" }).use(authz({ sessions, authorizer })).post(
    "/me/link-previews",
    {
      caller: true,
      parse: "json",
      body: LinkPreviewBody,
      response: {
        200: LinkPreviewAnswer,
        401: LinkPreviewRefused[401],
        403: LinkPreviewRefused[403],
        502: LinkPreviewRefused[502],
        503: LinkPreviewRefused[503],
        ...ALWAYS,
      },
      detail: {
        summary: "Read an article's title, description, day and picture",
        description:
          "Fetches the https page once through the egress guard (public addresses only, redirects re-checked) and " +
          "reads its Open Graph, Twitter and HTML tags; the picture they name is fetched the same way and answered " +
          "as base64, for the member's browser to add as an ordinary upload. A page that cannot be read answers " +
          "`link_unreadable`; one that cannot be reached now, `link_unavailable`. `busy`: the caller already has a " +
          "preview under way, or this process has as many as it reads at once; try again.",
        tags: ["page"],
      },
    },
    async ({ session, request, body, status }) => {
      if (!URL.canParse(body.uri) || new URL(body.uri).protocol !== "https:") {
        return status(502, problem(502, "link_unreadable"));
      }
      const taken = await previewPlaces(session.did, request.signal, async () => {
        const read = await linkPreview(body.uri, request.signal);
        return read.ok ? { ok: true as const, answer: answerOf(read.preview) } : read;
      });
      // A caller who left hears nothing, whatever it says.
      if (!taken.ok) return status(503, problem(503, "busy"));
      const read = taken.value;
      if (read.ok) return read.answer;
      switch (read.reason) {
        case "unreadable":
          return status(502, problem(502, "link_unreadable"));
        case "unavailable":
          return status(503, problem(503, "link_unavailable"));
        default:
          return unreachable(read.reason);
      }
    },
  );
}
