// Breaks bun-home: Bun's S3 client belongs to src/adapters/s3/.
import { S3Client } from "bun";

export const client = new S3Client({});
