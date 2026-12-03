-- phase: contract
-- A sign-up no longer draws its chat account in the database: the trigger cannot tell whether chat is configured, so a
-- stack without chat kept pending rows that account deletion then refused. The API draws the row after Better Auth's
-- insert, only where chat is configured (adapters/auth better-auth.ts `drawChatAccount`); the first ticket's
-- ensureAccount still draws one for any member without.
DROP TRIGGER chat_account_drawn ON auth.account;
--> statement-breakpoint
DROP FUNCTION app.draw_chat_account();
