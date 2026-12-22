// The shared identity resolver for tests, over whatever stands in for the network: a PLC directory, `.well-known`
// hosts and DNS are not ours (T5).
import type { Fetch } from "../egress/index.ts";
import { createIdentity, type IdentityOptions } from "./identity.ts";

export const TEST_PLC = new URL("https://plc.test");

type Answers = {
  readonly fetch: Fetch;
  /** TXT records by name; none unless given. */
  readonly txt?: (name: string) => Promise<readonly string[] | null>;
};

/** Fixtures' PDS hosts stand on reserved names, so they count as the stack's own. */
export const identityOver = (
  { fetch, txt = () => Promise.resolve(null) }: Answers,
  options: Partial<Omit<IdentityOptions, "network">> = {},
) =>
  createIdentity({
    network: { fetch, txt },
    plcUrl: TEST_PLC,
    internalHosts: ["pds.test", "pds.example", "owner.test", "writer.test"],
    ttlMs: 300_000,
    absentTtlMs: 60_000,
    max: 100,
    isMember: () => Promise.resolve(false),
    ...options,
  });

/** A PLC directory that publishes these documents, by DID, and 404s any other; every other host 404s too. */
export const plcAnswering =
  (documents: (did: string) => object | undefined): Fetch =>
  (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const document = url.origin === TEST_PLC.origin ? documents(decodeURIComponent(url.pathname.slice(1))) : undefined;
    return Promise.resolve(
      document === undefined
        ? new Response(null, { status: 404 })
        : Response.json(document, { headers: { "content-type": "application/did+ld+json" } }),
    );
  };

export const didDocument = (did: string, pds: string, handles: readonly string[] = []) => ({
  "@context": ["https://www.w3.org/ns/did/v1"],
  id: did,
  alsoKnownAs: handles.map((handle) => `at://${handle}`),
  service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: pds }],
});

/** A reader's `options`, with the identity resolver on the same fake network as the hosts it reads. */
export const online = <Options extends { readonly fetch: Fetch; readonly identity: unknown }>(
  options: Omit<Options, "identity"> & { readonly fetch: Fetch },
): Options => ({ ...options, identity: identityOver({ fetch: options.fetch }) }) as unknown as Options;
