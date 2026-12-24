// The evidence package kept for a known-abuse match (safety.ts): what unset already held about the upload, sealed to a
// public key whose private half Alex keeps offline, so this server can write a package and never read one. A plaintext
// manifest of content hashes and times shows the package unaltered. Packages live apart from member data, outside
// account deletion; who may open one, and when they are destroyed, is in docs/domains.md.
import { createHash, randomUUID } from "node:crypto";
import type { Did } from "../../shared/identity/index.ts";
import type { EvidenceKeeper, MatchedUpload } from "./safety.ts";

export type EvidenceManifest = {
  readonly v: 1;
  readonly id: string;
  readonly kind: "picture_match";
  readonly sealedAt: string;
  /** SHA-256 of the sealed text, as stored. */
  readonly sealed: string;
  /** SHA-256 of each item inside the package, by name. */
  readonly items: Readonly<Record<string, string>>;
};

export type EvidencePackage = {
  readonly id: string;
  readonly sealed: string;
  readonly manifest: EvidenceManifest;
  /** The account, sealed for the job that reports the match again, until its report is taken (safety.ts). */
  readonly unreported?: string | undefined;
};

/** Seals a package's bytes to the offline key, bound to its id. */
export type EvidenceSeal = (id: string, plaintext: Uint8Array) => string;
/** Keeps a package; throws when it could not. */
export type EvidenceStore = (evidence: EvidencePackage) => Promise<void>;

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function itemsOf(upload: MatchedUpload, handle: string | undefined) {
  const { did, image, pdq, match, context } = upload;
  return {
    account: JSON.stringify({ did, handle: handle ?? null }),
    upload: JSON.stringify({
      at: context.at.toISOString(),
      address: context.address ?? null,
      device: context.device ?? null,
    }),
    match: JSON.stringify({ list: match.list, listed: match.hash, distance: match.distance, pdq }),
    picture: image.webp,
  };
}

export function createEvidenceKeeper(deps: {
  readonly seal: EvidenceSeal;
  readonly store: EvidenceStore;
  /** Seals the account a report is owed about, bound to the package's id. Undefined where there is nobody to report to. */
  readonly owe?: ((id: string, did: Did) => Promise<string>) | undefined;
  readonly handleOf?: (did: Did) => Promise<string | undefined>;
  readonly now?: () => Date;
  readonly newId?: () => string;
}): EvidenceKeeper {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  return async (upload) => {
    // The port logs its own failure; the package is kept without the handle.
    // ast-grep-ignore: no-silent-catch
    const handle = await deps.handleOf?.(upload.did).catch(() => undefined);
    const items = itemsOf(upload, handle);
    const id = newId();
    const sealedAt = now().toISOString();
    const hashes = Object.fromEntries(Object.entries(items).map(([name, value]) => [name, sha256(value)]));
    const contents = {
      v: 1,
      id,
      kind: "picture_match",
      sealedAt,
      items: {
        ...Object.fromEntries(Object.entries(items).filter(([name]) => name !== "picture")),
        picture: Buffer.from(items.picture).toString("base64"),
      },
      hashes,
      picture: { type: "image/webp", width: upload.image.width, height: upload.image.height },
    };
    const sealed = deps.seal(id, new TextEncoder().encode(JSON.stringify(contents)));
    await deps.store({
      id,
      sealed,
      manifest: { v: 1, id, kind: "picture_match", sealedAt, sealed: sha256(sealed), items: hashes },
      unreported: await deps.owe?.(id, upload.did),
    });
    return id;
  };
}
