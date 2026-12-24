// The caller's notification settings: which senders' notifications are shown and counted on the badge. Stored in
// their private space; each route asks the authorizer about the caller's own account first.
import { Elysia } from "elysia";
import type { Authorizer } from "../../../shared/authz/index.ts";
import { authz } from "../../../shared/http/route-guards.ts";
import { ALWAYS, problem } from "../../../shared/http/problem.ts";
import { unreachable } from "../../../utils/unreachable.ts";
import type { SessionsPort } from "../../session/contracts.ts";
import type { NotificationSettingsPort, SourcesRead } from "./contracts.ts";
import {
  SettingsBody,
  SettingsConflict,
  SettingsEditBody,
  SettingsFailed,
  SettingsInvalid,
  SettingsRefused,
} from "./model.ts";

export type NotificationSettingsDeps = {
  readonly sessions: Pick<SessionsPort, "current" | "viewer">;
  readonly notificationSettings: NotificationSettingsPort;
  readonly authorizer: Authorizer;
};

const bodyOf = ({ sources, old }: SourcesRead) => ({ data: sources, ...(old === true ? { old } : {}) });

export function plugin({ sessions, notificationSettings, authorizer }: NotificationSettingsDeps) {
  const responses = {
    200: SettingsBody,
    401: SettingsRefused[401],
    403: SettingsRefused[403],
    502: SettingsFailed,
    503: SettingsRefused[503],
    ...ALWAYS,
  };
  return new Elysia({ name: "notification-settings" })
    .use(authz({ sessions, authorizer }))
    .get(
      "/me/notification-settings",
      {
        authz: { resource: "account", action: "read_notifications", whileInactive: "own account" },
        response: responses,
        detail: {
          summary: "The senders that may notify the caller, and whether each is shown and counted",
          description:
            "Security, people, and each plugin the caller installed that holds the notify grant, read with the " +
            "caller's `notifications` section of `sh.unset.preferences/self`. No entry means shown and counted. Security is locked. " +
            "While their server does not answer, the choices as last read (`old`). `saving`: hidden, not saved there yet.",
          tags: ["notifications"],
        },
      },
      async ({ request, status }) => {
        const member = await sessions.viewer(request.headers);
        if (member === null) return status(401, problem(401, "no_session"));
        const result = await notificationSettings.list(member);
        if (result.ok) return bodyOf(result);
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    )
    .patch(
      "/me/notification-settings",
      {
        authz: { resource: "account", action: "manage_notifications", whileInactive: "own account" },
        parse: "json",
        body: SettingsEditBody,
        response: { ...responses, 409: SettingsConflict, 422: SettingsInvalid },
        detail: {
          summary: "Change whether senders are shown and counted",
          description:
            "Sets the fields given for each sender listed and keeps the rest; `reset` takes the caller's own choice " +
            "away, and needs `was`, the one they were shown. Hiding holds at once, also while their server does not " +
            "answer: then `saving`. Security, or a sender not listed, is refused as invalid_request, and one more " +
            "than the 500 the list holds as settings_full. The same choice changed elsewhere meanwhile, or since it " +
            "was shown, answers conflict.",
          tags: ["notifications"],
        },
      },
      async ({ request, body, status }) => {
        const member = await sessions.viewer(request.headers);
        if (member === null) return status(401, problem(401, "no_session"));
        if (body.changes.some(({ reset, was }) => reset === true && was === undefined))
          return status(422, problem(422, "invalid_request"));
        const result = await notificationSettings.edit(member, body.changes);
        if (result.ok) return bodyOf(result);
        if (result.reason === "invalid_request") return status(422, problem(422, "invalid_request"));
        if (result.reason === "full") return status(422, problem(422, "settings_full"));
        if (result.reason === "conflict") return status(409, problem(409, "conflict"));
        const { reason } = result;
        switch (reason) {
          case "session_ended":
            return status(401, problem(401, reason));
          case "scope_missing":
            return status(403, problem(403, reason));
          case "failed":
            return status(502, problem(502, reason));
          case "pds_unreachable":
            return status(503, problem(503, reason));
          default:
            return unreachable(reason);
        }
      },
    );
}
