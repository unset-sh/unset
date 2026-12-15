// A preview of the article a member is adding to a card: its title, description, day and picture, read once from the
// page by the server, so the member's browser never reaches the other site. A session is all it needs; no resource is
// asked of the authorizer. The address is never logged.
import { Elysia } from "elysia";
import { authz, type AuthzDeps } from "../../server/http/route-guards.ts";
import { ALWAYS, problem } from "../../server/http/problem.ts";
import { unreachable } from "../../shared/unreachable.ts";
import {
  ARTICLE_DESCRIPTION_GRAPHEMES,
  ARTICLE_PICTURE_ALT_GRAPHEMES,
  ARTICLE_TITLE_GRAPHEMES,
  type LinkPreview,
  type LinkPreviewPort,
} from "./contracts.ts";
import { LinkPreviewAnswer, LinkPreviewBody, LinkPreviewRefused } from "./model.ts";

export type LinkPreviewDeps = AuthzDeps & {
  readonly linkPreview: LinkPreviewPort;
};

const segmenter = new Intl.Segmenter();

/** `text` cut to `graphemes`, with an ellipsis when it was longer; undefined stays undefined. */
export function cut(text: string | undefined, graphemes: number): string | undefined {
  if (text === undefined || text === "") return undefined;
  const parts = [...segmenter.segment(text)];
  return parts.length <= graphemes
    ? text
    : `${parts
        .slice(0, graphemes - 1)
        .map((part) => part.segment)
        .join("")
        .trimEnd()}…`;
}

function answerOf(preview: LinkPreview) {
  const title = cut(preview.title, ARTICLE_TITLE_GRAPHEMES);
  const description = cut(preview.description, ARTICLE_DESCRIPTION_GRAPHEMES);
  const alt = cut(preview.picture?.alt, ARTICLE_PICTURE_ALT_GRAPHEMES);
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

export function linkPreviewRoutes({ sessions, authorizer, linkPreview }: LinkPreviewDeps) {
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
          "`link_unreadable`; one that cannot be reached now, `link_unavailable`.",
        tags: ["page"],
      },
    },
    async ({ body, status }) => {
      if (!URL.canParse(body.uri) || new URL(body.uri).protocol !== "https:") {
        return status(502, problem(502, "link_unreadable"));
      }
      const read = await linkPreview(body.uri);
      if (read.ok) return answerOf(read.preview);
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
