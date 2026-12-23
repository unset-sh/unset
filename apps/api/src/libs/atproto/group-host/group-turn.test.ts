// A group's writes inside a turn, over the OAuth library's own session: it sends a write again with the DPoP nonce the
// host asks for (RFC 9449 section 9; @atproto/oauth-client 0.11.1 fetch-dpop.js), and the turn can go in between. The
// group host stands in and asks each write for a nonce it has not given before.
import { expect, test } from "bun:test";
import { CARD_COLLECTION } from "../../../shared/documents/public-page.ts";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import type { Logger } from "../../../shared/log/index.ts";
import { createOAuthClient } from "../oauth/oauth-client.ts";
import { identity, signingKeyset } from "../oauth/test-oauth-server.ts";
import type { PdsCall } from "../pds/repo-record.ts";
import { createActAsGroup } from "./as-group.ts";
import { createGroupMembership, metaSpace } from "./membership.ts";
import { createTabStore } from "./tab-store.ts";
import { tabSpace } from "./tabs.ts";

const ME = parseDid("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") as Did;
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const CID = "bafyreig5deljnyk6f3rjgqinajcuyx4umgrcjhponvl4oxzgj2xlqorxqi";
const HOST = "https://groups.unset.test";
const CARD = {
  op: "create",
  collection: CARD_COLLECTION,
  rkey: "3jzfcijpj2z2a",
  record: { text: "hi" },
} as const;
const BLOB = {
  $type: "blob",
  ref: { $link: CID },
  mimeType: "image/webp",
  size: 1,
};

const silent: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  logError: () => {},
};
const none = {
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(),
  del: () => Promise.resolve(),
};
const pdsCall = (async (_ctx, _did, op) => {
  const agent = {
    com: {
      atproto: {
        server: {
          getServiceAuth: async () => ({ data: { token: "member-jwt" } }),
        },
      },
    },
  };
  return { kind: "ok", value: await op(agent as never, undefined as never) };
}) as PdsCall;

const METADATA = {
  issuer: HOST,
  authorization_endpoint: `${HOST}/oauth/authorize`,
  token_endpoint: `${HOST}/oauth/token`,
  pushed_authorization_request_endpoint: `${HOST}/oauth/par`,
  require_pushed_authorization_requests: true,
  response_types_supported: ["code"],
  token_endpoint_auth_methods_supported: ["private_key_jwt"],
  token_endpoint_auth_signing_alg_values_supported: ["ES256"],
  dpop_signing_alg_values_supported: ["ES256"],
  client_id_metadata_document_supported: true,
};
const ANSWERS: Record<string, object> = {
  "org.atgrp.internal.getGroupAuth": {
    did: GROUP,
    accessJwt: "group-jwt",
    scope: "atproto",
  },
  "org.atgrp.internal.listSpaceRecords": { records: [] },
  "com.atproto.repo.uploadBlob": { blob: BLOB },
  "com.atproto.space.applyWrites": {
    results: [
      {
        uri: `${tabSpace(GROUP, "public")}/${GROUP}/${CARD_COLLECTION}/${CARD.rkey}`,
        cid: CID,
      },
    ],
  },
  "com.atproto.space.putRecord": { cid: CID },
};

/** The host, what it was sent as the group, and a turn that is lost with the challenge to a write of `losing`. */
async function groupHost(losing?: string) {
  const sent: string[] = [];
  let held = true;
  let nonces = 0;
  let wanted: string | undefined;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as string, init);
    const url = new URL(request.url);
    if (url.pathname === "/.well-known/oauth-authorization-server") return Response.json(METADATA);
    const nsid = url.pathname.replace("/xrpc/", "");
    if (url.searchParams.get("space") === metaSpace(GROUP)) {
      const uri = `${metaSpace(GROUP)}/${GROUP}/org.atgrp.about/self`;
      const value = { $type: "org.atgrp.about", displayName: "Riders" };
      return Response.json({
        records: [{ uri, repo: GROUP, cid: "about-1", value }],
      });
    }
    if (request.headers.get("authorization")?.startsWith("DPoP ") !== true) return Response.json(ANSWERS[nsid]);
    const claims = Buffer.from(request.headers.get("dpop")?.split(".")[1] ?? "", "base64url").toString();
    const { nonce } = JSON.parse(claims) as { nonce?: string };
    const challenged = wanted === undefined || nonce !== wanted;
    sent.push(`${nsid.split(".").pop()}${challenged ? "" : " with the nonce"}`);
    if (!challenged) {
      wanted = undefined;
      return Response.json(ANSWERS[nsid]);
    }
    wanted = `nonce-${(nonces += 1)}`;
    if (nsid.endsWith(`.${losing}`)) held = false;
    const headers = {
      "www-authenticate": 'DPoP error="use_dpop_nonce"',
      "dpop-nonce": wanted,
    };
    return Response.json({ error: "use_dpop_nonce" }, { status: 401, headers });
  };
  const { client } = await createOAuthClient({
    redirectUri: "https://unset.example/auth/callback",
    signingKeyset,
    stateStore: none,
    sessionStore: none,
    requestLock: async (_name, work) => work(),
    fetch,
    identityResolver: identity.oauth,
    knownPds: identity.knownPds,
    log: silent,
  });
  const host = {
    url: new URL(HOST),
    did: "did:web:groups.unset.test",
    pdsCall,
    fetch,
    hosted: async () => ({ ok: true, handle: "riders.c.unset.test" }) as const,
  };
  const inTurn = {
    ...host,
    asGroup: createActAsGroup({ ...host, client }),
    stillHeld: async () => held,
  };
  const tab = await createTabStore(inTurn)(ME, GROUP, "public");
  if (!tab.ok) throw new Error(tab.failure);
  return { tab: tab.value, membership: createGroupMembership(inTurn), sent };
}

test("a tab's save is sent again with the nonce the host asks for", async () => {
  const { tab, sent } = await groupHost();
  expect(await tab.applyWrites(GROUP, [CARD], "space")).toEqual({
    ok: true,
    records: [{ rkey: CARD.rkey, cid: CID }],
  });
  expect(sent).toEqual(["applyWrites", "applyWrites with the nonce"]);
});

test("a tab's save is not sent again once its turn is lost, and says that nothing was saved", async () => {
  const { tab, sent } = await groupHost("applyWrites");
  expect(await tab.applyWrites(GROUP, [CARD], "space")).toEqual({
    ok: false,
    failure: "pds_unreachable",
  });
  expect(sent).toEqual(["applyWrites"]);
});

test("a tab's picture is not sent again once its turn is lost", async () => {
  const { tab, sent } = await groupHost("uploadBlob");
  expect(await tab.uploadPicture(GROUP, new Uint8Array([1]))).toEqual({
    ok: false,
    failure: "pds_unreachable",
  });
  expect(sent).toEqual(["uploadBlob"]);
});

test("a community's new picture is not put on its about once the turn is lost", async () => {
  const { membership, sent } = await groupHost("putRecord");
  expect(await membership.setAvatar(ME, GROUP, new Uint8Array([1]), "about-1")).toEqual({
    ok: false,
    failure: "host_unreachable",
  });
  expect(sent).toEqual(["uploadBlob", "uploadBlob with the nonce", "putRecord"]);
});
