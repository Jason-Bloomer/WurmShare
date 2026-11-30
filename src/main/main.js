/*
 * main.js - Electron entry point.
 * ===========================================================================
 * The WinForms build is ONE borderless, TopMost, colour-keyed form covering
 * the whole virtual screen, with the panels as child controls. A window that
 * spans every monitor is not possible on macOS (and click-through colour keys
 * are not portable), so here every panel is its own frameless, always-on-top
 * window positioned at  virtualScreenOrigin + panel.Location  - the same
 * coordinates the original stores in UserSettings.ini. The panel z-order of
 * the original form (CaptureSurface > UpdateNotif > QuickStart > Debug >
 * Settings > Master) is re-imposed whenever any panel window is activated.
 *
 * All panel windows are opened by the master renderer with window.open, so
 * they share ONE renderer process (memory) and one JS context that owns all
 * the "controls" - like the single UI thread of the WinForms app.
 * ===========================================================================
 */
'use strict';
const { app, BrowserWindow, ipcMain, screen, net, shell, dialog, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { WurmShareOverlay } = require('./overlay');
const { ScreenCapture } = require('./capture');
const { selfUpdate } = require('./updater');

// Linux: run through X11/XWayland so absolute window positioning, always-on-top
// and screen capture work (Wayland forbids all three for ordinary clients).
if (process.platform === 'linux' && !process.env.WURMSHARE_ALLOW_WAYLAND) {
    app.commandLine.appendSwitch('ozone-platform', 'x11');
}
app.commandLine.appendSwitch('disable-renderer-backgrounding');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const ROOT = path.join(__dirname, '..', '..');
const { augmentLayout, PANEL_DRAG_SOURCE } = require('../shared/layout-augment');
const layout = augmentLayout(JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'layout.json'), 'utf8')));

// Panel windows, bottom -> top (reverse of Form.Controls order + CaptureSurface BringToFront)
const STACK = ['MasterPanel', 'SettingsPanel', 'DebugPanel', 'QuickStartGuidePanel', 'UpdateNotifPanel', 'CaptureSurface'];
const wins = {};               // name -> BrowserWindow
let masterWin = null;
let overlay = null;
let capture = null;
let partyTimer = null;
let restacking = false;

// ── Paths / platform defaults ───────────────────────────────────────────────

function settingsFile() {
    // Original: My.Application.Info.DirectoryPath & "\UserSettings.ini" (next to the exe).
    const candidates = [];
    if (process.platform === 'win32') {
        if (process.env.PORTABLE_EXECUTABLE_DIR) candidates.push(process.env.PORTABLE_EXECUTABLE_DIR);
        if (app.isPackaged) candidates.push(path.dirname(process.execPath));
    } else if (process.platform === 'linux' && process.env.APPIMAGE) {
        candidates.push(path.dirname(process.env.APPIMAGE));
    }
    if (process.env.WURMSHARE_SETTINGS_DIR) candidates.unshift(process.env.WURMSHARE_SETTINGS_DIR);
    for (const dir of candidates) {
        try { fs.accessSync(dir, fs.constants.W_OK); return path.join(dir, 'UserSettings.ini'); } catch (_) { /* next */ }
    }
    return path.join(app.getPath('userData'), 'UserSettings.ini');
}

function defaultGamePaths() {
    const home = os.homedir();
    if (process.platform === 'win32') {
        return { standalone: 'C:\\Program Files\\Wurm Online\\', steam: 'C:\\Program Files\\Steam\\steamapps\\common\\Wurm Online\\gamedata\\' };
    }
    if (process.platform === 'darwin') {
        return { standalone: home + '/wurm/', steam: home + '/Library/Application Support/Steam/steamapps/common/Wurm Online/gamedata/' };
    }
    return { standalone: home + '/wurm/', steam: home + '/.steam/steam/steamapps/common/Wurm Online/gamedata/' };
}

function windowsAnsiCodePage() {
    if (process.platform !== 'win32') return 65001;
    try {
        const out = require('child_process').execFileSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { encoding: 'utf8', windowsHide: true });
        const m = /ACP\s+REG_SZ\s+(\d+)/.exec(out);
        return m ? parseInt(m[1], 10) : 1252;
    } catch (_) { return 1252; }
}

// ── Geometry ────────────────────────────────────────────────────────────────

function virtualScreen() {
    const ds = screen.getAllDisplays();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const d of ds) {
        x0 = Math.min(x0, d.bounds.x); y0 = Math.min(y0, d.bounds.y);
        x1 = Math.max(x1, d.bounds.x + d.bounds.width); y1 = Math.max(y1, d.bounds.y + d.bounds.height);
    }
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function panelBounds(name) {
    const o = virtualScreen();
    if (name === 'CaptureSurface') {
        const cs = overlay._captureSurface;
        return { x: o.x + cs.x, y: o.y + cs.y, width: Math.max(1, cs.width), height: Math.max(1, cs.height) };
    }
    const p = overlay.c[name];
    return { x: o.x + p.Left, y: o.y + p.Top, width: Math.max(1, p.Width), height: Math.max(1, p.Height) };
}

function panelVisible(name) {
    return name === 'CaptureSurface' ? overlay._captureSurface.visible : overlay.c[name].Visible;
}

function applyWindow(name) {
    const w = wins[name];
    if (!w || w.isDestroyed()) return;
    const b = panelBounds(name);
    const cur = w.getBounds();
    if (cur.x !== b.x || cur.y !== b.y || cur.width !== b.width || cur.height !== b.height) {
        w.setBounds(b);
    }
    const vis = panelVisible(name);
    if (vis && !w.isVisible()) { w.showInactive(); restack(); }
    else if (!vis && w.isVisible()) w.hide();
}

function restack() {
    if (restacking) return;
    restacking = true;
    try {
        STACK.forEach((n, i) => {
            const w = wins[n];
            if (!w || w.isDestroyed() || !w.isVisible()) return;
            if (process.platform === 'darwin') w.setAlwaysOnTop(true, 'screen-saver', i + 1);
            w.moveTop();
        });
    } finally { restacking = false; }
}

function windowOptions(name) {
    const isMaster = name === 'MasterPanel';
    const b = overlay ? panelBounds(name) : { x: 0, y: 0, width: 100, height: 100 };
    const opts = {
        x: b.x, y: b.y, width: b.width, height: b.height, useContentSize: true,
        frame: false, transparent: false, resizable: false, movable: false, minimizable: false,
        maximizable: false, fullscreenable: false, hasShadow: false, thickFrame: false, roundedCorners: false,
        alwaysOnTop: true, skipTaskbar: !isMaster, show: false, title: '',
        backgroundColor: name === 'CaptureSurface' ? '#000000' : '#203040',
        icon: path.join(ROOT, 'build', 'icon.png'),
        enableLargerThanScreen: true,
        webPreferences: isMaster ? {
            preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true,
            nodeIntegration: false, backgroundThrottling: false, spellcheck: false,
        } : undefined,
    };
    return opts;
}

function setupWindow(name, w) {
    wins[name] = w;
    w.setAlwaysOnTop(true, process.platform === 'darwin' ? 'screen-saver' : 'normal', STACK.indexOf(name) + 1);
    if (process.platform === 'darwin') w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    w.setMenu(null);
    w.on('focus', () => setImmediate(restack));
    w.on('close', (e) => { if (name !== 'MasterPanel' && !app.isQuitting) { e.preventDefault(); } });
}

// ── Platform services handed to the overlay ────────────────────────────────

function send(channel, payload) {
    if (masterWin && !masterWin.isDestroyed()) masterWin.webContents.send(channel, payload);
}

function schedulePartySend() {
    if (partyTimer) return;
    partyTimer = setTimeout(() => { partyTimer = null; send('party', overlay.partySnapshot()); }, 16);
}

async function webRequestGetString(url) {
    // System.Net.WebRequest.Create(url).GetResponse() + ReadToEnd(), with its error texts.
    let u;
    try { u = new URL(url); } catch (_) { u = null; }
    if (!u) throw new Error('Invalid URI: The format of the URI could not be determined.');
    if (!/^https?:$/.test(u.protocol)) throw new Error(`The URI prefix is not recognized.`);
    let resp;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 100000);
    try {
        resp = await net.fetch(url, { signal: ac.signal, redirect: 'follow' });
    } catch (e) {
        const m = String(e && e.message || '');
        if (ac.signal.aborted) throw new Error('The operation has timed out');
        if (/NAME_NOT_RESOLVED/.test(m)) throw new Error(`The remote name could not be resolved: '${u.hostname}'`);
        if (/CERT|SSL/.test(m)) throw new Error('The underlying connection was closed: Could not establish trust relationship for the SSL/TLS secure channel.');
        throw new Error('Unable to connect to the remote server');
    } finally { clearTimeout(t); }
    if (resp.status < 200 || resp.status > 299) {
        throw new Error(`The remote server returned an error: (${resp.status}) ${resp.statusText || ''}.`.replace(' .', '.'));
    }
    return new TextDecoder('utf-8').decode(await resp.arrayBuffer());
}

function unhandledException(e) {
    console.error(e);
    if (!masterWin || masterWin.isDestroyed()) return;
    const detail = `${e && e.name ? e.name : 'Exception'}: ${e && e.message ? e.message : e}`;
    dialog.showMessageBox(masterWin, {
        type: 'error', title: 'WurmShare',
        message: 'Unhandled exception has occurred in your application. If you click Continue, the application will ignore this error and attempt to continue. If you click Quit, the application will close immediately.',
        detail: (e && e.message) ? e.message : String(e),
        buttons: ['Details', 'Continue', 'Quit'], defaultId: 1, cancelId: 1,
    }).then(({ response }) => {
        if (response === 2) quit();
        else if (response === 0) dialog.showMessageBox(masterWin, { type: 'info', title: 'Details', message: detail, detail: e && e.stack ? e.stack : '' });
    });
}

function quit() {
    app.isQuitting = true;
    for (const w of Object.values(wins)) if (w && !w.isDestroyed()) w.destroy();
    app.quit();
}

function createPlatform() {
    return {
        fetch: (url, init) => net.fetch(url, init),
        webRequestGetString,
        formOrigin: () => { const v = virtualScreen(); return { x: v.x, y: v.y }; },
        virtualScreenSize: () => { const v = virtualScreen(); return { width: v.width, height: v.height }; },
        primaryScreenBounds: () => screen.getPrimaryDisplay().bounds,
        captureRegions: (list) => capture.captureRegions(list),
        userName: (() => { try { return os.userInfo().username; } catch (_) { return process.env.USER || process.env.USERNAME || ''; } })(),
        settingsFile: settingsFile(),
        iniCodePage: windowsAnsiCodePage(),
        pathSep: path.sep,
        defaultGamePaths: defaultGamePaths(),
        controlChanged(name, prop, value) {
            if (STACK.includes(name) && (prop === 'Visible' || prop === 'Location' || prop === 'Size')) applyWindow(name);
            send('ctl', { name, prop, value });
        },
        captureSurfaceChanged(cs) {
            if (wins.CaptureSurface) applyWindow('CaptureSurface');
            send('cs', cs);
        },
        partyInvalidated: schedulePartySend,
        unhandledException,
        selfUpdate: (version, log) => selfUpdate({
            version, log, app, fetchImpl: (u, i) => net.fetch(u, i),
            exePath: process.execPath, appImage: process.env.APPIMAGE,
        }).catch(e => unhandledException(e)),
        openExternal: (url) => shell.openExternal(url),
        exit: quit,
    };
}

// ── IPC from the renderer (user input on the "controls") ───────────────────

let dragPoll = null;
function startDrag(source, button) {
    stopDrag();
    const pt0 = screen.getCursorScreenPoint();
    if (source === 'cs:nub') overlay.CaptureNub_MouseDown(pt0, button);
    else overlay.Movable_MouseDown(source);
    let last = { x: NaN, y: NaN };
    dragPoll = setInterval(() => {
        const pt = screen.getCursorScreenPoint();
        if (pt.x === last.x && pt.y === last.y) return;
        last = pt;
        if (source === 'cs:nub') overlay.CaptureNub_MouseMove(pt);
        else overlay.MouseMoveFrom(source, pt);
    }, 8);
    dragPoll.source = source; dragPoll.button = button;
}
function stopDrag() {
    if (!dragPoll) return;
    const { source, button } = dragPoll;
    clearInterval(dragPoll); dragPoll = null;
    if (source === 'cs:nub') overlay.CaptureNub_MouseUp(button);
    else overlay.Movable_MouseUp(source);
}

function wireIpc() {
    ipcMain.handle('init', () => ({
        layout, snapshot: overlay.form.snapshot(), party: overlay.partySnapshot(),
        cs: Object.assign({}, overlay._captureSurface), stack: STACK, platform: process.platform, dragSource: PANEL_DRAG_SOURCE,
        locale: app.getLocale(),
    }));
    ipcMain.on('ui', (_e, ev) => {
        const ctl = overlay.c[ev.name];
        overlay._guard(() => {
            switch (ev.type) {
                case 'click': if (ctl) ctl.performClick ? ctl.performClick() : ctl.userClick(); break;
                case 'check': if (ctl) ctl.userClick(); break;
                case 'text': if (ctl) ctl.Text = ev.value; break;
                case 'nud-up': ctl.userUp(); break;
                case 'nud-down': ctl.userDown(); break;
                case 'nud-commit': ctl.userCommitText(ev.value); break;
                case 'rtb-edit': ctl.userSetPlainText(ev.value); break;
                case 'drag-start': startDrag(ev.source, ev.button); break;
                case 'drag-end': stopDrag(); break;
            }
        });
    });
}

// ── App lifecycle ───────────────────────────────────────────────────────────

app.whenReady().then(() => {
    protocol.handle('app', (req) => {
        const u = new URL(req.url);
        const file = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
        if (!file.startsWith(ROOT)) return new Response('forbidden', { status: 403 });
        return net.fetch(require('url').pathToFileURL(file).toString());
    });

    capture = new ScreenCapture();
    overlay = new WurmShareOverlay(createPlatform(), layout);
    overlay.WurmShare_Load();                 // Form.Load

    wireIpc();
    masterWin = new BrowserWindow(windowOptions('MasterPanel'));
    setupWindow('MasterPanel', masterWin);
    masterWin.webContents.setWindowOpenHandler(({ frameName }) => {
        if (!STACK.includes(frameName)) return { action: 'deny' };
        return { action: 'allow', overrideBrowserWindowOptions: windowOptions(frameName) };
    });
    const logConsole = (tag) => (e) => { if (process.env.WURMSHARE_DEBUG) console.log(`[${tag}] ${e.message} (${e.sourceUrl}:${e.lineNumber})`); };
    if (process.env.WURMSHARE_DEBUG) setTimeout(async () => {
        for (const [n, w] of Object.entries(wins)) {
            try {
                const r = await w.webContents.executeJavaScript('location.href + " body=" + document.body.innerHTML.length');
                console.log('[debug]', n, 'pid', w.webContents.getOSProcessId(), r, JSON.stringify(w.getBounds()), 'visible', w.isVisible());
            } catch (e) { console.log('[debug]', n, 'error', e.message); }
        }
    }, 5000);
    masterWin.webContents.on('console-message', logConsole('MasterPanel'));
    masterWin.webContents.on('did-create-window', (w, { frameName }) => {
        w.webContents.on('console-message', logConsole(frameName));
        setupWindow(frameName, w);
        applyWindow(frameName);
    });
    // Any other way of closing (Alt+F4, taskbar, Cmd+Q) goes through the close button's path,
    // so the party is told we left before the app exits.
    masterWin.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); overlay.Button7_Click(); } });
    masterWin.on('closed', () => quit());
    masterWin.loadURL('app://wurmshare/src/renderer/index.html');
    masterWin.once('ready-to-show', () => {
        // Form.Show(): visible panels appear; the form takes activation.
        applyWindow('MasterPanel');
        masterWin.show();
        for (const n of STACK) applyWindow(n);
        restack();
    });
    screen.on('display-metrics-changed', () => { for (const n of STACK) applyWindow(n); });
    screen.on('display-added', () => { for (const n of STACK) applyWindow(n); });
    screen.on('display-removed', () => { for (const n of STACK) applyWindow(n); });
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
    if (!app.isQuitting && overlay) { e.preventDefault(); overlay.Button7_Click(); }
});

module.exports = { STACK };
