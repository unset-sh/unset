// Explicit first-boot operator command, run inside the API image on the private data network.
// OpenFGA v1.23.0 POST /stores: https://openfga.dev/api/service#/Stores/CreateStore
// This deliberately creates one store per invocation; save its ID and do not rerun on an existing deployment.
import { file } from "bun";

try {
  const key = (await file("/run/secrets/openfga_key").text()).trim();
  if (key.length < 16) throw new Error("invalid key");
  const response = await fetch("https://openfga:8080/stores", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "unset-staging" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("store creation failed");
  const result = (await response.json()) as { id?: unknown };
  if (typeof result.id !== "string" || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(result.id)) {
    throw new Error("invalid store response");
  }
  process.stdout.write(`${result.id}\n`);
} catch {
  // Never print the response or transport exception: either may carry credentials or remote content.
  process.stderr.write("OpenFGA store creation failed; check readiness, TLS and the mounted key.\n");
  process.exitCode = 1;
}
