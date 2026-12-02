// GET /legal/terms, /legal/privacy and /legal/domains: the document from lib/legal with its contacts filled from the
// server's settings. The route's matcher (params/legal.ts) admits only those three names.
import { legalDocument } from "#lib/legal/documents.ts";
import { config } from "#lib/server/runtime.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = ({ params }) => ({
  document: legalDocument(params.document, {
    privacyContact: config.PRIVACY_CONTACT,
    supportContact: config.SUPPORT_CONTACT,
  }),
});
