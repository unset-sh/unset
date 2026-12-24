// A person signing in with their browser on a real PDS, for the .check.ts files that need our own OAuth grant.
import { PDS, type TestAccount } from "./accounts.check.ts";

/** The PDS's pages for a person (@atproto/oauth-provider-api 0.12.2 dist/constants.js), and the CSRF pair they use. */
const PAGES = "/@atproto/oauth-provider/~api";

export const { issuer } = (await (await fetch(`${PDS}/.well-known/oauth-authorization-server`)).json()) as {
  issuer: string;
};
/** The PDS calls itself by its public name; here it listens at SPACES_PDS. */
export const toPds = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = new Request(input as string, init);
  const url = new URL(request.url);
  if (url.origin !== new URL(issuer).origin) return new Response(null, { status: 503 });
  const headers = new Headers(request.headers);
  headers.set("host", url.host);
  const body = request.body === null ? {} : { body: await request.arrayBuffer() };
  return fetch(`${PDS}${url.pathname}${url.search}`, { method: request.method, headers, redirect: "manual", ...body });
};

/**
 * The person's browser on the PDS's own pages: signs in with the password, agrees, and comes back with the answer.
 * `allowed`: the permissions the person leaves in, each as the client asked for it; all of them when left out.
 */
export async function agree(account: TestAccount, page: URL, allowed?: string): Promise<URLSearchParams> {
  const cookies = new Map<string, string>();
  const visit = async (url: string, headers: Record<string, string>, body?: unknown) => {
    const answer = await toPds(url, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...headers,
        "user-agent": "check",
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of answer.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
    }
    return answer;
  };
  const opened = await visit(page.href, {
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  });
  if (opened.status !== 200) throw new Error(`the sign-in page answered ${opened.status}`);
  const send = async (path: string, body: unknown, authorization = "") => {
    const answer = await visit(
      `${issuer}${PAGES}${path}`,
      {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "same-origin",
        origin: new URL(issuer).origin,
        referer: page.href,
        "x-csrf-token": cookies.get("csrf-token") ?? "",
        ...(authorization === "" ? {} : { authorization }),
      },
      body,
    );
    if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
    return (await answer.json()) as Record<string, unknown>;
  };
  const signedIn = await send("/sign-in", { locale: "en", identifier: account.handle, password: account.password });
  const { url } = await send(
    "/consent",
    { did: account.did, scope: allowed },
    `Bearer ${String(signedIn.ephemeralToken)}`,
  );
  return new URL(String(url)).searchParams;
}
