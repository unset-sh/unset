// GET /plugins/<name>/wrapper/<ui>: a page of ours, which the plugin's page frames and which frames the plugin's own UI
// page in turn and hands it its channel. What a frame may navigate to is decided by the page around it, and an app page admits
// the embed sites too; this one's policy admits that one UI page and nothing else (pluginWrapperCsp). `?at=` goes on as
// the UI page's location hash. Opened as anything but a frame it is refused, as the UI page is.
import { error } from "@sveltejs/kit";
import { pluginWrapperCsp, WRAPPER_SCRIPT, WRAPPER_STYLE } from "#lib/server/http/csp.ts";
import { config } from "#lib/server/runtime.ts";
import { asPlace, onlyFramed } from "#lib/server/plugin-frames.ts";
import type { RequestHandler } from "./$types";

/** A plugin's name (plugin-contract manifest.ts) and a SHA-256: neither can add to the policy or the markup. */
const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const UI = /^[0-9a-f]{64}$/;

export const GET: RequestHandler = ({ params, url, request }) => {
  onlyFramed(request);
  if (!NAME.test(params.name) || !UI.test(params.ui)) error(404, "plugins.not_found");
  // Not `resolve`, whose answer on the server is relative to this page and so no address for a policy.
  const frame = `/plugins/${params.name}/frame/${params.ui}`;
  const at = asPlace(url.searchParams.get("at"));
  const src = `${frame}${at === null ? "" : `#${at.replaceAll("&", "&amp;")}`}`;
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plugin</title><style>${WRAPPER_STYLE}</style><script>${WRAPPER_SCRIPT}</script></head>` +
      `<body><iframe title="Plugin page" sandbox="allow-scripts" src="${src}"></iframe></body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": pluginWrapperCsp(`${config.ORIGIN}${frame}`),
      },
    },
  );
};
