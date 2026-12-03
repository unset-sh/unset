-- phase: contract
-- Notices of chat (modules/chat): the member's chat key was reset, or the history its resets kept was deleted. The
-- check is replaced whole, so the file is a contract; every reason the earlier release writes, the new check still takes.
ALTER TABLE "app"."notification" DROP CONSTRAINT "notification_reason", ADD CONSTRAINT "notification_reason" CHECK ("reason" IN ('sign_in', 'follow_request', 'friend_request', 'follow_accepted', 'friend_accepted', 'follow_ended', 'friend_ended', 'follower_removed', 'chat_key_reset', 'chat_history_deleted'));