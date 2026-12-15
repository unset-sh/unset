// The test app: the whole internal API over fake clients (src/libs/testing) and failing ports (./index.ts), called
// with `app.handle()` as https://elysiajs.com/patterns/unit-test shows.
import type { Fakes } from "../../../libs/testing/index.ts";
import { testClients } from "../../../libs/testing/index.ts";
import { createLogger } from "../../../shared/log/index.ts";
import { createServer } from "../serve.ts";
import { testDeps } from "./index.ts";

const quiet = createLogger({ service: "test", commit: "0".repeat(40), env: "test", write: () => {} });

/** The app with `fakes` for the shared clients; `deps` overrides the ports a not yet converted module still takes. */
export function testApp(fakes: Fakes = {}, deps: Parameters<typeof testDeps>[0] = {}) {
  return createServer(testDeps({ ...deps, probes: testClients(fakes) }), quiet);
}
