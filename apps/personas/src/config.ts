// One tester container's configuration, read once at boot. Every origin and allowed host must be a staging one (guard.ts).
import { defineEntrypointConfig, list, optionalSecretFile, secretFile, str, url } from "@unset-sh/server-kit";

export const configSchema = defineEntrypointConfig("personas", {
  /** unset.sh on staging, where every visit starts. */
  PERSONAS_WEB_ORIGIN: url({
    protocols: ["https:"],
    default: "https://staging.unset.sh",
  }),
  /** The Messages site on staging, whose frame the persona reads inside the box. */
  PERSONAS_CHAT_ORIGIN: url({
    protocols: ["https:"],
    default: "https://staging.unset.cc",
  }),
  /** Staging's PDS, which holds the personas' accounts and asks for their passwords. */
  PERSONAS_PDS_ORIGIN: url({
    protocols: ["https:"],
    default: "https://staging.unset.ac",
  }),
  /**
   * Staging's PDS as `enroll` reaches it, on the internal network: its admin and invite-code routes are not served
   * on the public names.
   */
  PERSONAS_PDS_ADMIN_ORIGIN: url({ protocols: ["http:", "https:"], default: "http://pds:2583" }),
  /** The handle suffix staging's PDS offers new accounts; it must be a staging one. */
  PERSONAS_HANDLE_DOMAIN: str({ pattern: /^(\.[a-z0-9-]+)+$/, default: ".staging.unset.name" }),
  /** The only hosts a persona's browser reaches; a leading dot covers a domain's subdomains. */
  PERSONAS_ALLOWED_HOSTS: list(str(), {
    default: ["staging.unset.sh", "staging.unset.cc", "staging.unset.ac", ".staging.unset.ac", ".c.staging.unset.name"],
  }),
  /** The one persona this container is home to, by id. */
  PERSONAS_PERSONA: str({ pattern: /^[a-z]+$/ }),
  /** Memory, secrets, browser state, bug reports and digests. A volume only this service mounts. */
  PERSONAS_STATE_DIR: str({ default: "/var/lib/personas" }),
  /** The bearer token this persona's Grok Bot sends to /mcp, from a file only. */
  PERSONAS_MCP_TOKEN: secretFile({ minBytes: 32 }),
  /** Chromium to launch, when the image's browser is not where Playwright looks. */
  PERSONAS_CHROMIUM_PATH: str({ default: "" }),
  /** Staging PDS admin password, for `enroll` only. */
  PDS_ADMIN_PASSWORD: optionalSecretFile({ minBytes: 8 }),
});
