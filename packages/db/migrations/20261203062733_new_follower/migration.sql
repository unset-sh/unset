-- phase: contract
-- Follows need no answer (Alex, 2026-12-03): a member is told someone followed them ('new_follower'). The check is
-- replaced whole, so the file is a contract; every reason the earlier release writes still passes the new check.
ALTER TABLE "app"."notification" DROP CONSTRAINT "notification_reason", ADD CONSTRAINT "notification_reason" CHECK ("reason" IN ('sign_in', 'follow_request', 'friend_request', 'follow_accepted', 'friend_accepted', 'follow_ended', 'friend_ended', 'follower_removed', 'chat_key_reset', 'chat_history_deleted', 'new_follower'));