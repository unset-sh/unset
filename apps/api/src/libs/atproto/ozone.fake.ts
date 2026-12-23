// Ozone's createReport for tests of libs/ozone, as strict about who reports as the real one is. Ozone 0.10.9 reads the reporter from
// the token's `iss`, and asks that DID's document for a signing key, a handle and a PDS before it looks at the
// signature (@atproto/identity 0.5.20 did/atproto-data.js `ensureAtpDocument`); without all three it answers 500.
// wiring/own-reports.check.ts asks the real one the same.
import { getHandle, getPdsEndpoint, getSigningDidKey } from "@atproto/common-web";
import { verifySignature } from "@atproto/crypto";
import type { Fetch } from "../egress/index.ts";

type Claims = { readonly iss: string; readonly aud: string; readonly lxm: string; readonly exp: number };
type Document = Parameters<typeof getHandle>[0];
export type TakenReport = { readonly reportedBy: string; readonly body: Record<string, unknown> };

/** `documentOf` answers what each reporter publishes, as Ozone would fetch it. */
export function ozoneAt(options: {
  readonly did: string;
  readonly documentOf: (did: string) => object | undefined;
  readonly now?: () => number;
}) {
  const reports: TakenReport[] = [];
  const problem = (status: number, error: string) => Response.json({ error }, { status });
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input as Request, init);
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const [header = "", payload = "", signature = ""] = token.split(".");
    if (signature === "") return problem(401, "BadJwt");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Claims;
    const document = options.documentOf(claims.iss) as Document | undefined;
    const key = document && getSigningDidKey(document);
    if (!document || !key || !getHandle(document) || !getPdsEndpoint(document))
      return problem(500, "InternalServerError");
    const signed = new TextEncoder().encode(`${header}.${payload}`);
    if (!(await verifySignature(key, signed, Buffer.from(signature, "base64url")))) return problem(401, "BadJwt");
    if (claims.aud !== options.did) return problem(401, "BadJwtAudience");
    if (claims.lxm !== new URL(request.url).pathname.replace("/xrpc/", "")) return problem(401, "BadJwtLexiconMethod");
    if (claims.exp * 1000 <= (options.now ?? Date.now)()) return problem(401, "JwtExpired");
    reports.push({ reportedBy: claims.iss, body: (await request.json()) as Record<string, unknown> });
    return Response.json({ id: reports.length, reportedBy: claims.iss });
  };
  return { fetch, reports };
}
