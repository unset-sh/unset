// Stands in for plc.directory in compose.yaml: keeps the last operation of each did:plc in memory and answers its DID
// document. It checks no signature. The endpoint staging's PDS names reads as that PDS's address on the test's outside
// network; any other endpoint is given as it was registered.
type Operation = {
  alsoKnownAs: string[];
  rotationKeys: string[];
  verificationMethods: Record<string, string>;
  services: Record<string, { type: string; endpoint: string }>;
};

const operations = new Map<string, Operation>();

const document = (did: string, operation: Operation) => ({
  "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
  id: did,
  alsoKnownAs: operation.alsoKnownAs,
  verificationMethod: Object.entries(operation.verificationMethods).map(([id, key]) => ({
    id: `${did}#${id}`,
    type: "Multikey",
    controller: did,
    publicKeyMultibase: key.replace("did:key:", ""),
  })),
  service: Object.entries(operation.services).map(([id, { type, endpoint }]) => ({
    id: `#${id}`,
    type,
    serviceEndpoint: endpoint === "https://staging.unset.ac" ? "http://pds.outside.test:2583" : endpoint,
  })),
});

Bun.serve({
  port: 2582,
  routes: {
    "/_health": () => Response.json({ version: "test" }),
    "/:did": {
      POST: async (request) => {
        operations.set(request.params.did, (await request.json()) as Operation);
        return new Response();
      },
      GET: ({ params }) => {
        const operation = operations.get(params.did);
        return operation ? Response.json(document(params.did, operation)) : new Response(null, { status: 404 });
      },
    },
    "/:did/data": ({ params }) => {
      const operation = operations.get(params.did);
      return operation ? Response.json({ did: params.did, ...operation }) : new Response(null, { status: 404 });
    },
    "/:did/log/last": ({ params }) => {
      const operation = operations.get(params.did);
      return operation ? Response.json(operation) : new Response(null, { status: 404 });
    },
  },
});
