// What a space host and a writer's host answer, for tests of the reader over a fake network: a credential bound to the
// key it was asked for, and a record with the MAC its request asks for. Both are made with @atproto/space 0.1.2, as the
// PDS makes them.
import { P256Keypair } from "@atproto/crypto";
import { createRecordMacHeaders, createSpaceCredential, decapsulate, parseMacRequest } from "@atproto/space";
import { fromJson, recordCid } from "@unset-sh/lexicons";

type Asked = { readonly input: string | URL | Request; readonly init?: RequestInit | undefined };

const headersOf = ({ input, init }: Asked) =>
  new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));

export async function spaceHost() {
  const keypair = await P256Keypair.create();
  let issued = 0;
  const taken = new Set<string>();
  return {
    /** A delegation token no one has used, as the viewer's PDS answers each request for one. */
    delegation: () => `delegation-${(issued += 1)}`,

    /** The key an account's document names for the MACs on its records. */
    verificationMethod: (did: string) => ({
      id: `${did}#atproto_kem`,
      type: "Multikey",
      controller: did,
      publicKeyMultibase: keypair.did().slice("did:key:".length),
    }),

    /** The answer to `authorizeSpaceSync`, or `refusal`. As on a PDS, either takes the token, and each is good once. */
    async credential({ input, init }: Asked, refusal?: Response): Promise<Response> {
      const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      const { space, credentialKey, delegationToken } = (await request.json()) as Record<
        "space" | "credentialKey" | "delegationToken",
        string
      >;
      if (taken.has(delegationToken))
        return Response.json({ error: "InvalidDelegationToken", message: "used before" }, { status: 400 });
      taken.add(delegationToken);
      if (refusal !== undefined) return refusal;
      type Made = Parameters<typeof createSpaceCredential>[0];
      const credential = await createSpaceCredential({
        iss: space.split("/")[1],
        sub: space,
        keyId: credentialKey,
        keypair,
      } as Made);
      return Response.json({ credential });
    },

    /** The answer to `getRecord`; `vouched` is what the MAC covers when that is not what is sent. */
    async record(asked: Asked, value: object, vouched: object = value): Promise<Response> {
      const url = new URL(asked.input instanceof Request ? asked.input.url : asked.input);
      const [space, repo, collection, rkey] = ["space", "repo", "collection", "rkey"].map((name) =>
        url.searchParams.get(name),
      );
      const uri = `${space}/${repo}/${collection}/${rkey}` as Parameters<typeof createRecordMacHeaders>[0];
      const cid = await recordCid(vouched);
      const link = fromJson({ $link: cid }) as Parameters<typeof createRecordMacHeaders>[1];
      const request = parseMacRequest(headersOf(asked).get("accept-signature") ?? undefined, "atproto-space-record");
      if (request === undefined) return Response.json({ uri, cid, value });
      const sharedSecret = decapsulate(keypair, request.keyShare);
      return Response.json({ uri, cid, value }, createRecordMacHeaders(uri, link, { ...request, sharedSecret }));
    },
  };
}
