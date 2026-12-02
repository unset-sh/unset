-- phase: expand
-- A member who deletes their unset.sh account loses their chat account row with the rest of what backend keeps about
-- them (src/adapters/postgres/member-rows.ts), after chat-admin has deactivated the Matrix account. Migration
-- 20261202154912_chat_account granted backend no DELETE, since only erasure removes a row.
GRANT DELETE ON app.chat_account TO backend;
