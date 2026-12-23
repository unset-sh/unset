// The privacy notice says server logs hold no IP address or account identifier. Our own loggers redact both; these are
// the settings that keep them out of the logs of services we do not write. `test.failing` marks what is not set yet:
// setting it makes the test fail until the mark is taken off.
import { expect, test } from "bun:test";
import { join } from "node:path";

const compose = Bun.YAML.parse(
  await Bun.file(join(import.meta.dir, "..", "deploy", "environments", "staging", "compose.coolify.yaml")).text(),
) as { services: Record<string, { environment?: Record<string, string>; command?: string[] }> };

// Postgres writes a slow statement's bound values, and a refused row's key as DETAIL
// (https://www.postgresql.org/docs/18/runtime-config-logging.html).
test.failing("Postgres logs neither a slow statement's values nor a refused row's key", () => {
  expect(compose.services.postgres?.command).toContain("log_parameter_max_length=0");
  expect(compose.services.postgres?.command).toContain("log_error_verbosity=terse");
});

// At `info` Ozone 0.10.9 logs each request with its URL and its headers, X-Forwarded-For included (dist/logger.js).
test.failing("Ozone logs no request", () => {
  expect(["warn", "error", "fatal"]).toContain(compose.services.ozone?.environment?.LOG_LEVEL ?? "info");
});
