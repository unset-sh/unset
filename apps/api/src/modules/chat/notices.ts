/** What the chat tells a member's notification inbox (domains/notifications REASONS), with the time as its topic. */
export type ChatNotice = "chat_key_reset" | "chat_history_deleted";

/** The same notice as an email to the member's proven security address: no name, no message, only what happened. */
export function chatNoticeMail(to: string, notice: ChatNotice, time: string, webOrigin: string | undefined) {
  const security = webOrigin === undefined ? "Settings > Security" : `${webOrigin}/settings/security`;
  return notice === "chat_key_reset"
    ? {
        to,
        subject: "Your unset.sh chat key was reset",
        text:
          `Your unset.sh chat key was reset on ${time}. Your old messages stay locked until you enter your old ` +
          `recovery key.\n\nNot you? Review your signed-in browsers and passkeys now: ${security}\n`,
      }
    : {
        to,
        subject: "Your old unset.sh messages were deleted",
        text:
          `The old messages kept for your old recovery keys and every photo and file you sent were deleted on ` +
          `${time}. No old recovery key can open them any more. Text your current key opens is untouched.\n\n` +
          `Not you? Review Security now: ${security}\n`,
      };
}
