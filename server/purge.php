<?php
/**
 * purge.php  —  database housekeeping (run from cron, not from a browser)
 * ============================================================================
 * Deletes messages older than MESSAGE_RETENTION_SECONDS and channels idle for
 * CHANNEL_RETENTION_DAYS (see config.php). Every WurmShare client sends its
 * complete state every 3 seconds, so nothing older than that is ever needed.
 *
 * Crontab (every minute):
 *   * * * * *  /usr/bin/php /path/to/WurmShare/purge.php >/dev/null 2>&1
 *
 * cPanel / Plesk "Cron Jobs": same command, schedule "Once Per Minute"
 * (or every 5 minutes - anything up to MESSAGE_RETENTION_SECONDS is fine).
 * ============================================================================
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {               // never runnable over the web
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/config.php';

// _common.php sends HTTP headers; in CLI that is harmless, so reuse its purge function.
require_once __DIR__ . '/_common.php';

try {
    $result = purgeOldData(getDB());
    echo gmdate('Y-m-d H:i:s') . " purged {$result['messages']} message(s), {$result['channels']} channel(s)\n";
} catch (Throwable $e) {
    fwrite(STDERR, 'purge failed: ' . $e->getMessage() . "\n");
    exit(1);
}
