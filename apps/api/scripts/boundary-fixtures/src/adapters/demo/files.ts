// Breaks bun-home: Bun's S3 client belongs to no adapter here (src/adapters/postgres/ and valkey/ only).
import { S3Client } from "bun";

export const client = new S3Client({});
