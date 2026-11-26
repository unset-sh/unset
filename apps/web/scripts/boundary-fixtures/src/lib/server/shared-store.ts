// Breaks bun-home: Bun's own modules belong to src/lib/server/valkey/ only.
import { RedisClient } from "bun";

export const store = new RedisClient();
