## Communication Server Setup

# Requirements
- A Web Host with:
-- PHP 8.0+ Support
-- MySQL Support
-- A registered public domain name ("likethis.com")

It should run on anything that fits those requirements.

# Installation Steps
Upload the contents of this directory to your server somewhere inside a publicly accessible directory. ("likethis.com/directory")
Ensure file permissions are set appropriately to allow public access to all these files.

This URL is what your users will type in for their new comms server. ("likethis.com/directory")

Edit the file "config.php" - update it with your own SQL host address, username and password.

Log into your MySQL server through whichever method you choose, and execute the included "setup.sql" file.
Or, in PhPMyAdmin, you can just copy the contents into the "SQL" tab.
This will create the necessary database, table and row structure for the comms system.
# Housekeeping (keeps the database small)
Clients send their complete state every 3 seconds, so old messages are never needed.
`purge.php` deletes messages older than `MESSAGE_RETENTION_SECONDS` (default 5 minutes) and
channels that have been idle for `CHANNEL_RETENTION_DAYS` (default 30; a group can simply
click "Create" again). Settings are in `config.php`.

Add a cron job that runs it every minute:

    * * * * *  /usr/bin/php /path/to/WurmShare/purge.php >/dev/null 2>&1

On cPanel/Plesk use "Cron Jobs" with the same command. If your host has no cron at all,
the server also purges occasionally on its own when messages are posted
(`PURGE_ON_REQUEST_CHANCE`).

# Upgrading an existing server
Run `migrate_v2.sql` once (it adds one column and one index), then upload the new PHP files.
A client's first poll after joining now only receives the last `JOIN_WINDOW_SECONDS` of
messages, so new members no longer download and replay the whole party history. This also
works for older v1.0.4 clients.
