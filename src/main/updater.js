/*
 * updater.js - port of UpdateButton1_Click ("Automatic Update").
 *
 * Windows: identical to the original - download
 *   https://github.com/Jason-Bloomer/WurmShare/releases/download/v<ver>/WurmShare.exe
 * to "<exe dir>\WurmShare.temp", write WurmShare-update.bat with the same
 * PING/taskkill/del/ren/relaunch chain, run it hidden.
 * Linux (AppImage) and macOS (.app) use the same download-then-swap idea with
 * a shell script, against the platform's release asset.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const RELEASE_BASE = 'https://github.com/Jason-Bloomer/WurmShare/releases/download/v';
const ASSET = {
    win32: 'WurmShare.exe',
    linux: 'WurmShare-x86_64.AppImage',
    darwin: 'WurmShare-mac-' + process.arch + '.zip',
};

async function getURLDataBin(fetchImpl, url, log) {
    try {
        const resp = await fetchImpl(url, { redirect: 'follow' });
        if (resp.status < 200 || resp.status > 299) throw new Error(`The remote server returned an error: (${resp.status}) ${resp.statusText || ''}.`);
        return Buffer.from(await resp.arrayBuffer());
    } catch (ex) {
        log('[net] Failed to download binary: ' + ex.message);
        return null;
    }
}

async function selfUpdate({ version, fetchImpl, log, app, exePath, appImage }) {
    const url = RELEASE_BASE + version + '/' + (ASSET[process.platform] || ASSET.win32);
    if (process.platform === 'win32') {
        const dir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(exePath);
        const exeName = path.basename(process.env.PORTABLE_EXECUTABLE_FILE || exePath);
        const bin = await getURLDataBin(fetchImpl, url, log);
        if (!bin) return;
        fs.writeFileSync(path.join(dir, 'WurmShare.temp'), bin);
        const strPath = path.join(dir, 'WurmShare-update.bat');
        const exe = path.join(dir, exeName);
        fs.writeFileSync(strPath,
            `PING localhost -n 3 >NUL && taskkill /F /IM "${exeName}" && PING localhost -n 6 >NUL && del "${exe}" && ren "${path.join(dir, 'WurmShare.temp')}" "${exeName}" && del "${strPath}" && PING localhost -n 3 >NUL  && "${exe}"\r\n`);
        spawn('cmd.exe', ['/c', strPath], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
        return;
    }
    if (process.platform === 'linux') {
        if (!appImage) { log('[net] Automatic update is only available for the AppImage build - use Manual Download.'); return; }
        const bin = await getURLDataBin(fetchImpl, url, log);
        if (!bin) return;
        const tmp = appImage + '.temp';
        fs.writeFileSync(tmp, bin, { mode: 0o755 });
        const sh = path.join(path.dirname(appImage), 'WurmShare-update.sh');
        fs.writeFileSync(sh, `#!/bin/sh\nsleep 2\nkill -9 ${process.pid} 2>/dev/null\nsleep 5\nmv -f "${tmp}" "${appImage}" && chmod +x "${appImage}" && rm -f "${sh}" && sleep 2 && "${appImage}" &\n`, { mode: 0o755 });
        spawn('/bin/sh', [sh], { detached: true, stdio: 'ignore' }).unref();
        return;
    }
    if (process.platform === 'darwin') {
        // exePath = .../WurmShare.app/Contents/MacOS/WurmShare
        const bundle = path.resolve(exePath, '..', '..', '..');
        if (!bundle.endsWith('.app')) { log('[net] Automatic update requires the packaged .app - use Manual Download.'); return; }
        const bin = await getURLDataBin(fetchImpl, url, log);
        if (!bin) return;
        const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'wurmshare-upd-'));
        const zip = path.join(tmpDir, 'update.zip');
        fs.writeFileSync(zip, bin);
        const sh = path.join(tmpDir, 'update.sh');
        fs.writeFileSync(sh, `#!/bin/sh\nsleep 2\nkill -9 ${process.pid} 2>/dev/null\nsleep 5\n/usr/bin/ditto -x -k "${zip}" "${tmpDir}/x" && NEW=$(ls -d "${tmpDir}"/x/*.app | head -1) && rm -rf "${bundle}" && mv "$NEW" "${bundle}" && sleep 2 && open "${bundle}"\n`, { mode: 0o755 });
        spawn('/bin/sh', [sh], { detached: true, stdio: 'ignore' }).unref();
    }
}

module.exports = { selfUpdate, RELEASE_BASE, ASSET };
