// The Strict-Transport-Security header every HTTPS service sends, from three config keys. Preload takes what the
// browsers' preload list requires (https://hstspreload.org/#submission-requirements): a year or more, subdomains too.
import { bool, type Config, int, withRule } from "./schema.ts";

const PRELOAD_MIN_AGE_S = 31_536_000;

const preloadHolds = (config: Readonly<Record<string, unknown>>): boolean =>
  config.HSTS_PRELOAD !== true ||
  (Number(config.HSTS_MAX_AGE_S) >= PRELOAD_MIN_AGE_S && config.HSTS_INCLUDE_SUBDOMAINS === true);

/** The HSTS keys: one day with subdomains and no preload unless set; preload refuses to load without its minimums. */
export const hstsFields = {
  HSTS_MAX_AGE_S: int({ min: 0, max: 63_072_000, default: 86_400 }),
  HSTS_INCLUDE_SUBDOMAINS: bool({ default: true }),
  HSTS_PRELOAD: withRule(bool({ default: false }), preloadHolds),
};

export type HstsConfig = Config<typeof hstsFields>;

/** The header's value, such as `max-age=86400; includeSubDomains`. */
export function hstsHeader(config: HstsConfig): string {
  return [
    `max-age=${config.HSTS_MAX_AGE_S}`,
    ...(config.HSTS_INCLUDE_SUBDOMAINS ? ["includeSubDomains"] : []),
    ...(config.HSTS_PRELOAD ? ["preload"] : []),
  ].join("; ");
}
