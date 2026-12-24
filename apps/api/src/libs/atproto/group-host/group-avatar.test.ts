import { describe, expect, test } from "bun:test";
import { type Did, parseDid } from "../../../shared/identity/index.ts";
import type { FoundPictureScreen } from "../../../modules/image/contracts.ts";
import type { ServiceIdentity } from "../service-identity.ts";
import { createGroupAvatars } from "./group-avatar.ts";
import type { HostedGroups } from "./hosted.ts";

const HOST = "did:web:groups.unset.test";
const GROUP = parseDid("did:plc:cccccccccccccccccccccccc") as Did;
const WEBP = new TextEncoder().encode(
  "RIFF8\x00\x00\x00WEBPVP8X\n\x00\x00\x00\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00VP8L\x06\x00\x00\x00pixelsXMP \x0b\x00\x00\x00<x>Jane</x>\x00",
);
const WEBP_CID = "bafkreih4j5i765zcp45qgcgt4eprrhjytufkk6xtshmulofcf7tju7dlum";

type Host = {
  group?: () => Response;
  file?: () => Response;
  screen?: (bytes: Uint8Array) => Awaited<ReturnType<FoundPictureScreen>>;
};

function avatars(host: Host = {}, hosted: HostedGroups = async () => ({ ok: true, handle: "riders.c.unset.test" })) {
  const screened: string[] = [];
  const asked: { lxm: string; auth: string | null; query: URLSearchParams }[] = [];
  const identity = {
    signServiceJwt: async ({ aud, lxm }: { aud: string; lxm: string }) => `unset-${aud}-${lxm}`,
  } as unknown as ServiceIdentity;
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const lxm = url.pathname.slice("/xrpc/".length);
    asked.push({ lxm, auth: new Headers(init?.headers).get("authorization"), query: url.searchParams });
    if (lxm === "org.atgrp.internal.getGroup")
      return host.group?.() ?? Response.json({ group: { did: GROUP, displayName: "Riders", avatar: WEBP_CID } });
    return host.file?.() ?? new Response(WEBP);
  };
  const read = createGroupAvatars({
    url: new URL("https://groups.unset.test"),
    did: HOST,
    identity,
    hosted,
    fetch,
    fileFetch: fetch,
    avatar: async (bytes, account) => (screened.push(account), host.screen?.(bytes) ?? { ok: true, bytes }),
  });
  return { read, asked, screened };
}

describe("a community's avatar", () => {
  test("the file its about record names comes from its meta space, as unset, once it is screened", async () => {
    const { read, asked, screened } = avatars();
    const shown = await read(GROUP, WEBP_CID);
    expect(shown).toEqual({ ok: true, bytes: WEBP });
    expect(screened).toEqual([GROUP]);
    expect(asked.map(({ lxm, auth }) => [lxm, auth])).toEqual([
      ["org.atgrp.internal.getGroup", `Bearer unset-${HOST}-org.atgrp.internal.getGroup`],
      ["org.atgrp.internal.getSpaceBlob", `Bearer unset-${HOST}-org.atgrp.internal.getSpaceBlob`],
    ]);
    expect(Object.fromEntries(asked[1]?.query ?? [])).toEqual({
      group: GROUP,
      space: `at:space/${GROUP}/org.atgrp.meta/self`,
      repo: GROUP,
      cid: WEBP_CID,
    });
  });

  test("an account that is not this host's has none here, and the host is not asked", async () => {
    for (const reason of ["not_found", "unavailable"] as const) {
      const { read, asked } = avatars({}, async () => ({ ok: false, reason }));
      expect(await read(GROUP, WEBP_CID)).toEqual({ ok: false, reason });
      expect(asked).toEqual([]);
    }
    const another = Response.json({ group: { did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", avatar: WEBP_CID } });
    expect(await avatars({ group: () => another }).read(GROUP, WEBP_CID)).toEqual({ ok: false, reason: "not_found" });
  });

  test("no avatar, another one than asked for, or a file that is not the one named is refused", async () => {
    const none = avatars({ group: () => Response.json({ group: { did: GROUP, displayName: "Riders" } }) });
    expect(await none.read(GROUP, undefined)).toEqual({ ok: false, reason: "not_found" });
    const other = avatars();
    expect(await other.read(GROUP, "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku")).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(other.asked).toHaveLength(1);
    const swapped = avatars({ file: () => new Response(new Uint8Array([1, 2, 3])) });
    expect(await swapped.read(GROUP, undefined)).toEqual({ ok: false, reason: "failed" });
    expect(swapped.screened).toEqual([]);
    const refused = avatars({ screen: () => ({ ok: false, reason: "not_found" }) });
    expect(await refused.read(GROUP, undefined)).toEqual({ ok: false, reason: "not_found" });
  });

  test("a closed community has none, and its file is not fetched", async () => {
    const group = { did: GROUP, displayName: "Riders", avatar: WEBP_CID, deactivated: true };
    const { read, asked, screened } = avatars({ group: () => Response.json({ group }) });
    expect(await read(GROUP, WEBP_CID)).toEqual({ ok: false, reason: "not_found" });
    expect(asked.map(({ lxm }) => lxm)).toEqual(["org.atgrp.internal.getGroup"]);
    expect(screened).toEqual([]);
  });

  test("a host that is down is unavailable; one that does not know the group is not_found", async () => {
    expect(await avatars({ group: () => new Response("", { status: 502 }) }).read(GROUP, undefined)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(
      await avatars({ group: () => Response.json({ error: "NotFound" }, { status: 400 }) }).read(GROUP, undefined),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});
