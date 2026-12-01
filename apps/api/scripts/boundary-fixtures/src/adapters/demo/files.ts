// Breaks bun-home: Bun's S3 client is not reached outside src/adapters/postgres/.
import { S3Client } from "bun";

export const client = new S3Client({});
