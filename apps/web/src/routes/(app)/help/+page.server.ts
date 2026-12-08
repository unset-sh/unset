// GET /help: answers to common questions, and where to ask the rest.
import { config } from "#lib/server/runtime.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = () => {
  const contact = config.SUPPORT_CONTACT;
  return {
    support:
      contact === undefined
        ? null
        : {
            href: contact.startsWith("https://") ? contact : `mailto:${contact}`,
            label: contact,
          },
  };
};
