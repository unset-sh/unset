// The Jev client both runners use. The key comes from OPENROUTER_API_KEY and is never printed.
import { TypeSafeClient } from "@typesafe-ai/sdk";

export function makeClient(model: string): TypeSafeClient {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("Set OPENROUTER_API_KEY in the environment (see README). Nothing was sent.");
  return new TypeSafeClient({
    apiKey,
    baseURL: process.env.JEV_BASE_URL ?? "https://openrouter.ai/api",
    defaultModel: model,
  });
}
