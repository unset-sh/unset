// The page a browser gets when the gate refuses a request before any route runs. SvelteKit renders +error.svelte
// only for thrown errors, so HTML requests get this page and others the code as text. It shows only the catalog's
// text and the request's reference, and loads the build's stylesheet on app and public routes only.
import { ERROR_MESSAGES } from "../../errors/index.ts";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/** Whether a refusal should be the page: a document request from a browser, not SvelteKit's data or action calls. */
export function wantsPage(request: Request, dataRequest: boolean): boolean {
  if (dataRequest || request.headers.has("x-sveltekit-action")) return false;
  return (request.headers.get("accept") ?? "").includes("text/html");
}

/** The refusal as SvelteKit's answer to a script-posted form action: a failure whose `error` is the catalog's text, in devalue's flat form. */
export function refusalAction(code: string, status: number, headers: Headers): Response {
  const text = ERROR_MESSAGES[code as keyof typeof ERROR_MESSAGES] ?? code;
  const out = new Headers(headers);
  out.set("content-type", "application/json");
  const body = JSON.stringify({ type: "failure", status, data: JSON.stringify([{ error: 1 }, text]) });
  return new Response(body, { status, headers: out });
}

/** The refusal page for `code`, with the refusal's status and headers, styled when given the build's stylesheet. */
export function refusalPage(
  code: string,
  status: number,
  headers: Headers,
  reference: string,
  stylesheet?: string,
): Response {
  const text = ERROR_MESSAGES[code as keyof typeof ERROR_MESSAGES] ?? code;
  const style = stylesheet === undefined ? "" : `\n    <link rel="stylesheet" href="${escapeHtml(stylesheet)}" />`;
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark light" />
    <meta name="robots" content="noindex" />
    <title>${escapeHtml(text)}</title>${style}
  </head>
  <body>
    <main id="main" class="mx-auto w-full max-w-3xl px-4 py-8">
      <h1>${escapeHtml(text)}</h1>
      <p>Reference <code>${escapeHtml(reference)}</code></p>
      <p><a href="/">Go to the home page</a></p>
    </main>
  </body>
</html>
`;
  const out = new Headers(headers);
  out.set("content-type", "text/html; charset=utf-8");
  return new Response(html, { status, headers: out });
}
