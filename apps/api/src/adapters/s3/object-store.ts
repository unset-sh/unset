// The object store: files the app keeps outside the database, in any S3-compatible bucket (RustFS locally and in
// tests, deploy/services/rustfs/). It speaks S3 through Bun's built-in client (Bun 1.4.5 docs/runtime/s3.mdx;
// bun-types s3.d.ts), so there is no SDK to install, and every setting is passed in: the client would otherwise
// fill a missing one from S3_* or AWS_* environment variables.
import { S3Client } from "bun";

/** What the app needs from a bucket. A feature names the part it uses as its own port. */
export type ObjectStore = {
  /** Writes the object, replacing any under the same key. */
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** The object's bytes, or undefined when there is none under the key. The caller keeps its type with its record. */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Removes the object; removing one that is not there succeeds. */
  delete(key: string): Promise<void>;
};

export type ObjectStoreOptions = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export class ObjectKeyError extends Error {
  override readonly name = "ObjectKeyError";
}

// Lowercase segments of letters, digits, `.`, `_` and `-`, joined by single slashes, at most 512 characters. Keys
// are made by the app, never taken from a request, but a key that could be read as a path (`..`, a leading or doubled
// slash) or that S3 services treat differently (capitals, spaces, other characters) is refused rather than sent.
const KEY = /^(?!.*(^|\/)\.\.?(\/|$))[a-z0-9._-]+(\/[a-z0-9._-]+)*$/;

function checked(key: string): string {
  if (key.length > 512 || !KEY.test(key)) throw new ObjectKeyError("object key is not in the allowed form");
  return key;
}

export function createObjectStore(options: ObjectStoreOptions): ObjectStore {
  const client = new S3Client({
    endpoint: options.endpoint,
    region: options.region,
    bucket: options.bucket,
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
  });
  return {
    async put(key, bytes, contentType) {
      await client.write(checked(key), bytes, { type: contentType });
    },
    async get(key) {
      const file = client.file(checked(key));
      try {
        return await file.bytes();
      } catch (error) {
        // The service's own error arrives as an S3Error carrying its code (Bun 1.4.5 docs/runtime/s3.mdx "Error codes").
        if ((error as { code?: unknown }).code === "NoSuchKey") return undefined;
        throw error;
      }
    },
    async delete(key) {
      await client.delete(checked(key));
    },
  };
}
