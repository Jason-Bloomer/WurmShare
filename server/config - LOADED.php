<?php
// ── Database config ──────────────────────────────────────────────────────────
const DB_HOST = 'mysql.wurmmaps.xyz';       // ← your MySQL hostname (You probably dont need to change this)
const DB_NAME = 'wurmmaps_datashare';   // ← the name of the MySQL database to use. (This must exist! Create it first by executing setup.sql)
const DB_USER = 'wurmmaps_login';       // ← your MySQL username
const DB_PASS = 'n87@#2s*h#@bfsY7';   // ← your MySQL password

const WURMSHARE_CURRENT_VERSION = '1.1.0';       // ← The version of the client the server expects
const WURMSHARE_MINIMUM_VERSION = '1.1.0';   // ← The oldest version of the client which is still compatible with future versions which may mix with it.

// ── Housekeeping (see purge.php) ─────────────────────────────────────────────
// Every client sends its COMPLETE state every 3 seconds, so old messages are never needed.
const JOIN_WINDOW_SECONDS       = 12;    // ← a client's first poll (since_id=0) only receives messages from the last N seconds
const MESSAGE_RETENTION_SECONDS = 300;   // ← messages older than this are deleted
const CHANNEL_RETENTION_DAYS    = 30;    // ← channels unused for this many days are deleted (0 = never). The group just clicks "Create" again.
const PURGE_ON_REQUEST_CHANCE   = 0.02;  // ← fallback when cron is unavailable: chance that a posted message also triggers a purge (0 = off)
