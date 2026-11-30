-- ===========================================================================
-- migrate_v2.sql  -  upgrade an EXISTING SecureChannel database for purge.php
-- ===========================================================================
-- Run once on servers set up with the original setup.sql:
--   mysql -u root -p securechannel < migrate_v2.sql
-- (New installs: setup.sql already contains these changes.)
-- ===========================================================================
USE securechannel;

ALTER TABLE channels ADD COLUMN last_active_at DATETIME NULL COMMENT 'Last message seen by purge.php' AFTER created_at;
ALTER TABLE messages ADD KEY idx_created (created_at);

-- Optional: clear out the backlog right away instead of waiting for the first purge.
DELETE FROM messages WHERE created_at < UTC_TIMESTAMP() - INTERVAL 300 SECOND;
