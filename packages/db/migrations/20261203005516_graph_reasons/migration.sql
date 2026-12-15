-- phase: contract
-- Notifications for follows and friendships (domains/graph): a request, an answer, or an ending, sent to the other
-- member's list as a pointer to their inbox space, which holds the record itself. The check is replaced whole, so the
-- file is a contract; the earlier release writes only 'sign_in', which the new check still takes.
ALTER TABLE "app"."notification" DROP CONSTRAINT "notification_reason", ADD CONSTRAINT "notification_reason" CHECK ("reason" IN ('sign_in', 'follow_request', 'friend_request', 'follow_accepted', 'friend_accepted', 'follow_ended', 'friend_ended', 'follower_removed'));