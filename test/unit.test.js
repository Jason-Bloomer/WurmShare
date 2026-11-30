// Unit tests for the ported logic. Run: npm test   (node --test, no Electron needed)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const VB = require('../src/shared/vb');
const { IniFile } = require('../src/shared/ini');
const Layouts = require('../src/shared/layouts');
const BA = require('../src/shared/bar-analysis');
const PMD = require('../src/shared/party-member-data');
const { LogStreamer } = require('../src/main/log-streamer');
const { WurmShareOverlay } = require('../src/main/overlay');
const { augmentLayout, MIN_SIZE } = require('../src/shared/layout-augment');
const layout = augmentLayout(require('../src/renderer/layout.json'));

const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wsu-'));

// ── VB runtime emulation ─────────────────────────────────────────────────────
test('P0 formatting follows .NET Framework (15 digits, half away from zero, "n %")', () => {
    assert.strictEqual(VB.formatP0(0.685), '69 %');
    assert.strictEqual(VB.formatP0(0.845), '85 %');          // naive Math.round(84.49999) would give 84
    assert.strictEqual(VB.formatP0(1), '100 %');
    assert.strictEqual(VB.formatP0(0), '0 %');
    assert.strictEqual(VB.formatP0(0.005), '1 %');
    assert.strictEqual(VB.formatP0(1 / 3), '33 %');
    assert.strictEqual(VB.formatP0(0.995), '100 %');
});
test('"0.0" formatting', () => {
    assert.strictEqual(VB.format0_0(12.05), '12.1');
    assert.strictEqual(VB.format0_0(0), '0.0');
    assert.strictEqual(VB.format0_0(19.95, ','), '20,0');
});
test('CInt(String) conversions as hit by LoadAllUserSettings', () => {
    assert.strictEqual(VB.cintString('3053'), 3053);
    assert.strictEqual(VB.cintString(' 12 '), 12);
    assert.strictEqual(VB.cintString('2.5'), 2);              // banker's rounding
    assert.strictEqual(VB.cintString('3.5'), 4);
    assert.strictEqual(VB.cintString('&H10'), 16);
    assert.throws(() => VB.cintString(''), /Conversion from string "" to type 'Integer' is not valid/);
    assert.throws(() => VB.cintString('abc'), /not valid/);
});
test('OrdinalIgnoreCase', () => {
    assert.ok(VB.equalsOrdinalIgnoreCase('Felinas', 'FELINAS'));
    assert.ok(!VB.equalsOrdinalIgnoreCase('Felinas', 'Felina'));
});

// ── INI (GetPrivateProfileString / WritePrivateProfileString) ────────────────
test('INI reads the original UserSettings.ini format', () => {
    const d = tmpdir(), f = path.join(d, 'UserSettings.ini');
    fs.writeFileSync(f, '[Application]\r\nServer=https://wurmmaps.xyz/WurmShare\r\nPassword= "quoted pw" \r\nPL_Main_X=3053\r\n[Other]\r\nServer=nope\r\n');
    const ini = new IniFile({ codePage: 1252 });
    assert.strictEqual(ini.getPrivateProfileString('application', 'SERVER', '', f), 'https://wurmmaps.xyz/WurmShare');
    assert.strictEqual(ini.getPrivateProfileString('Application', 'Password', '', f), 'quoted pw');
    assert.strictEqual(ini.getPrivateProfileString('Application', 'Missing', '', f), '');
});
test('INI writes replace in place and append new keys/sections with CRLF', () => {
    const d = tmpdir(), f = path.join(d, 'UserSettings.ini');
    const ini = new IniFile({ codePage: 1252 });
    ini.writePrivateProfileString('Application', 'Server', 'a', f);
    ini.writePrivateProfileString('Application', 'Password', 'p', f);
    ini.writePrivateProfileString('Application', 'Server', 'b', f);
    assert.strictEqual(fs.readFileSync(f, 'latin1'), '[Application]\r\nServer=b\r\nPassword=p\r\n');
    ini.writePrivateProfileString('Application', 'Password', 'caf\u00e9', f);
    assert.strictEqual(fs.readFileSync(f)[fs.readFileSync(f).length - 3], 0xE9);        // ANSI 1252
    assert.strictEqual(ini.getPrivateProfileString('Application', 'Password', '', f), 'caf\u00e9');
});

// ── CaptureSurfacePanel / PartyGrid layout ───────────────────────────────────
test('capture surface layout and clamping match CaptureSurfacePanel', () => {
    const cs = Layouts.newCaptureSurface();
    cs.height = Layouts.basePanelHeight(cs);
    assert.strictEqual(cs.height, 41);
    let l = Layouts.captureSurfaceLayout(cs);
    assert.deepStrictEqual([l.hpStam.h, l.favor.h, l.water.h, l.food.h, l.nub.y], [13, 10, 8, 8, 31]);
    assert.deepStrictEqual([l.water.w, l.food.x, l.food.w], [100, 100, 100]);
    assert.strictEqual(Layouts.minimumPanelHeight(cs), Math.ceil(31 / 8) + 10);
    Layouts.setSize(cs, 5, 1);
    assert.deepStrictEqual([cs.width, cs.height], [16, 14]);
    Layouts.setFavorVisible(cs, false);
    l = Layouts.captureSurfaceLayout(cs);
    assert.strictEqual(l.favor.w, 0);
});
test('PartyGrid reflow', () => {
    const mk = (fav) => ({ visible: true, data: Object.assign(new PMD(), { FavorEnabled: fav }) });
    const r = Layouts.reflow([mk(false), mk(true), mk(false)], 2, 288);
    assert.deepStrictEqual(r[0], { x: 6, y: 6, w: 135, h: 83 });
    assert.deepStrictEqual(r[1], { x: 147, y: 6, w: 135, h: 83 });
    assert.deepStrictEqual(r[2], { x: 6, y: 95, w: 135, h: 71 });
});

// ── Bar analysis ─────────────────────────────────────────────────────────────
function bmp(w, h, f) {
    const data = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = f(x, y); data.set([c[0], c[1], c[2], 255], (y * w + x) * 4); }
    return { width: w, height: h, data };
}
test('AnalyseHpStamBar: green from left, red from right, gap between', () => {
    const b = bmp(200, 13, (x) => x < 120 ? [40, 170, 60] : x >= 160 ? [170, 30, 30] : [38, 34, 30]);
    const r = BA.analyseHpStamBar(b, 22, 3, 3, 65);
    assert.strictEqual(r.Stamina, 0.6); assert.strictEqual(r.Health, 0.8);
});
test('AnalyseBarFill tolerates <=3px anti-aliased gaps, stops on longer gaps, respects floor', () => {
    const b = bmp(100, 8, (x) => (x < 50 && !(x >= 20 && x < 23)) ? [50, 120, 220] : [30, 30, 30]);
    assert.strictEqual(BA.analyseBarFill(b, 22, 3, 3, 65), 0.5);
    const b2 = bmp(100, 8, (x) => (x < 50 && !(x >= 20 && x < 25)) ? [50, 120, 220] : [30, 30, 30]);
    assert.strictEqual(BA.analyseBarFill(b2, 22, 3, 3, 65), 0.2);
    const dim = bmp(100, 8, () => [20, 50, 30]);                  // spread 30 but max 50 < floor 65
    assert.strictEqual(BA.analyseBarFill(dim, 22, 3, 3, 65), 0);
});

// ── Log streamer ─────────────────────────────────────────────────────────────
test('log streamer: skips existing content, then emits new lines (CR, LF, CRLF), skips empties', () => {
    const d = tmpdir(), f = path.join(d, 'log.txt');
    const s = new LogStreamer(), got = [];
    s.stream(f, l => got.push(l));                                   // missing file: nothing
    fs.writeFileSync(f, 'old 1\r\nold 2\r\n');
    s.stream(f, l => got.push(l));                                   // first read jumps to end
    fs.appendFileSync(f, 'new A\r\n\r\nnew B\nnew C\rpartial');
    s.stream(f, l => got.push(l));
    assert.deepStrictEqual(got, ['new A', 'new B', 'new C', 'partial']);
    fs.writeFileSync(f, 'x');                                        // shrink: never reads again
    s.stream(f, l => got.push(l));
    assert.strictEqual(got.length, 4);
});

// ── Form1 behaviour (fake platform) ──────────────────────────────────────────
function makeOverlay(iniText, extra = {}) {
    const d = tmpdir(), f = path.join(d, 'UserSettings.ini');
    if (iniText !== null) fs.writeFileSync(f, iniText);
    const changes = [];
    const platform = Object.assign({
        fetch: async () => { throw new Error('offline'); },
        webRequestGetString: async () => { throw new Error('Unable to connect to the remote server'); },
        formOrigin: () => ({ x: 0, y: 0 }), virtualScreenSize: () => ({ width: 1920, height: 1080 }),
        primaryScreenBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
        captureRegions: async () => ({}), userName: 'osuser', settingsFile: f, iniCodePage: 1252, pathSep: '\\',
        defaultGamePaths: { standalone: 'C:\\Program Files\\Wurm Online\\', steam: 'C:\\Program Files\\Steam\\steamapps\\common\\Wurm Online\\gamedata\\' },
        controlChanged: (n, p, v) => changes.push([n, p, v]), captureSurfaceChanged: () => {}, partyInvalidated: () => {},
        unhandledException: (e) => { throw e; }, selfUpdate: () => {}, openExternal: () => {}, exit: () => {},
    }, extra);
    const o = new WurmShareOverlay(platform, layout);
    o.WurmShare_Load();
    o._cooldownTimer.Stop();
    return { o, f, changes };
}
const FULL_INI = fs.readFileSync(path.join(__dirname, 'fixtures', 'UserSettings.ini'), 'latin1');

test('loads the original INI: positions, sizes, path, columns', () => {
    const { o } = makeOverlay(FULL_INI);
    assert.deepStrictEqual(o.c.MasterPanel.Location, { x: 3053, y: 491 });
    assert.strictEqual(o.c.GamePathTextBox.Text, 'H:\\Programs\\wurm\\');
    assert.strictEqual(o._partyGrid.Columns, 1);
    assert.strictEqual(o._captureSurface.x, 3106);
    assert.strictEqual(o.SelfData.PlayerName, 'osuser');            // Character= empty -> Environment.UserName
});
test('quirk preserved: a missing key makes Load throw and re-save defaults', () => {
    const { o, f } = makeOverlay('[Application]\r\nServer=https://example.org/ws\r\nPassword=secret\r\n');
    assert.strictEqual(o.c.ServerAddressBox.Text, 'https://wurmmaps.xyz/WurmShare');   // never applied
    const ini = new IniFile({ codePage: 1252 });
    assert.strictEqual(ini.getPrivateProfileString('Application', 'Password', '', f), '');  // overwritten
});
test('quirk preserved: FavorEnabled is only set when CheckBox1 changes in-session', () => {
    const { o } = makeOverlay(FULL_INI.replace('Favor=Disabled', 'Favor=Enabled'));
    assert.strictEqual(o.c.CheckBox1.Checked, true);
    assert.strictEqual(o.SelfData.FavorEnabled, false);
    o.c.CheckBox1.userClick(); o.c.CheckBox1.userClick();
    assert.strictEqual(o.SelfData.FavorEnabled, true);
});
test('quirk preserved: switching Standalone -> Steam leaves both radios unchecked (handler re-entrancy)', () => {
    const { o } = makeOverlay(FULL_INI);
    o.c.RadioButton2.userClick();
    assert.strictEqual(o.c.RadioButton1.Checked, false);
    assert.strictEqual(o.c.RadioButton2.Checked, false);
    assert.ok(o.c.GamePathTextBox.Text.includes('Steam'));
    o.c.RadioButton2.userClick();                                    // second click checks it
    assert.strictEqual(o.c.RadioButton2.Checked, true);
});
test('quirk preserved: own cooldown drains twice per tick (self panel + explicit tick)', () => {
    const { o } = makeOverlay(FULL_INI);
    o.CombatParser('The troll is sprawling on the ground.', o.c.CombatTextBox);
    assert.strictEqual(o.SelfData.CooldownRemainingMs, 20000);
    o._cooldownTimer_Tick();
    assert.strictEqual(o.SelfData.CooldownRemainingMs, 19900);
});
test('combat parser: targeting/shelter mapping incl. original substring-order quirks', () => {
    const { o } = makeOverlay(FULL_INI);
    const cases = [['You move into position to target the upper left parts', 7], ['You move into position to target the upper parts', 8],
        ['You move into position to target the lower left parts', 4 /* "left parts" matched first */], ['You move into position to target the center parts', 5]];
    for (const [line, key] of cases) { o.CombatParser(line, o.c.CombatTextBox); assert.strictEqual(o.SelfData.SelectedNumpadKey, key, line); }
    o.CombatParser('You shelter the left parts', o.c.CombatTextBox);
    assert.notStrictEqual(o.SelfData.ShelterDirection, 4);        // the "4 = left" branch is unreachable in the original
});
test('non-combat lines reset combat state only after 5 passes', () => {
    const { o } = makeOverlay(FULL_INI);
    o.CombatParser('You cut the troll.', o.c.CombatTextBox);
    for (let i = 0; i < 5; i++) { o.CombatParser('nothing', o.c.CombatTextBox); assert.strictEqual(o.SelfData.IsInCombat, true); }
    o.CombatParser('nothing', o.c.CombatTextBox);
    assert.strictEqual(o.SelfData.IsInCombat, false);
});
test('incoming data: self-echo dropped case-insensitively; new members added; chat logged raw', () => {
    const { o } = makeOverlay(FULL_INI);
    const other = new PMD(); other.PlayerName = 'Remote'; other.FavorEnabled = true;
    o.ApplyIncomingMemberData(PMD.tryFromJson(other.toJson()));
    const echo = new PMD(); echo.PlayerName = 'OSUSER';
    o.ApplyIncomingMemberData(echo);
    assert.deepStrictEqual(o._partyGrid.Panels.map(p => p.Data.PlayerName), ['osuser', 'Remote']);
    o.AddEvent('hello');
    assert.strictEqual(o.c.NetCommsTextBox.Text, '\r\nhello');
});
test('version check: optional vs required update', async () => {
    const answers = { version: '"1.1.2"', minversion: '"1.1.0"' };
    const { o } = makeOverlay(FULL_INI, { webRequestGetString: async (u) => answers[u.split('/').pop().replace('?', '')] });
    await o.CheckForUpdates('https://x');
    assert.strictEqual(o.c.UpdateNotifPanel.Visible, true);
    assert.strictEqual(o.c.UpdateButton2.Visible, true);
    assert.strictEqual(o.API_Update_Required, false);
    answers.minversion = '"1.1.1"';
    await o.CheckForUpdates('https://x');
    assert.strictEqual(o.API_Update_Required, true);
    assert.strictEqual(o.c.UpdateButton2.Visible, false);
    assert.deepStrictEqual(o.c.UpdateNotifPanel.Location, { x: 743, y: 470 });   // CInt(1920/2 - 434/2), CInt(1080/2 - 139/2)
});

// ── Window behaviour added in the port ──────────────────────────────────────
test('resize grabber: corner follows the cursor even with a monitor left of the primary (negative origin)', () => {
    const { o } = makeOverlay(FULL_INI, { formOrigin: () => ({ x: -1920, y: 0 }) });
    const mp = o.c.MasterPanel;                         // form coords; screen x = Left - 1920
    o.Movable_MouseDown('MasterPanelResizeGrabber');
    o.MouseMoveFrom('MasterPanelResizeGrabber', { x: mp.Left - 1920 + 400, y: mp.Top + 500 });
    assert.deepStrictEqual(mp.Size, { w: 400, h: 500 });
    o.MouseMoveFrom('MasterPanelResizeGrabber', { x: mp.Left - 1920 + 5, y: mp.Top + 5 });
    assert.deepStrictEqual(mp.Size, { w: 150, h: 100 });  // minimum size, never collapses
});
test('every panel except the capture surface has a working grabber and close button', () => {
    const { o } = makeOverlay(FULL_INI);
    for (const [grab, panel] of [['SettingsResizeGrabber', 'SettingsPanel'], ['DebugResizeGrabber', 'DebugPanel'],
        ['QuickStartResizeGrabber', 'QuickStartGuidePanel'], ['UpdateNotifResizeGrabber', 'UpdateNotifPanel']]) {
        const p = o.c[panel];
        o.Movable_MouseDown(grab);
        o.MouseMoveFrom(grab, { x: p.Left + 950, y: p.Top + 600 });
        o.Movable_MouseUp(grab);
        assert.deepStrictEqual(p.Size, { w: 950, h: 600 }, panel);
        o.Movable_MouseDown(grab); o.MouseMoveFrom(grab, { x: p.Left, y: p.Top }); o.Movable_MouseUp(grab);
        assert.deepStrictEqual(p.Size, { w: MIN_SIZE[panel].w, h: MIN_SIZE[panel].h }, panel + ' min');
    }
    o.Button1_Click(); o.c.DebugPanel.Visible = true; o.c.QuickStartGuidePanel.Visible = true;
    assert.strictEqual(o._captureSurface.visible, true);
    o.c.SettingsCloseButton.performClick();
    assert.strictEqual(o.c.SettingsPanel.Visible, false);
    assert.strictEqual(o._captureSurface.visible, false);  // same as closing via the gear
    o.c.DebugCloseButton.performClick(); o.c.QuickStartCloseButton.performClick();
    assert.strictEqual(o.c.DebugPanel.Visible, false);
    assert.strictEqual(o.c.QuickStartGuidePanel.Visible, false);
});
test('new panel sizes are saved, restored, and an original-client INI without them still loads', () => {
    const { o, f } = makeOverlay(FULL_INI);
    assert.deepStrictEqual(o.c.SettingsPanel.Size, { w: 313, h: 557 });   // designer default
    assert.strictEqual(o.c.ServerAddressBox.Text, 'https://wurmmaps.xyz/WurmShare');
    o.c.SettingsPanel.setSize(400, 600);
    o.SaveAllUserSettings();
    const again = makeOverlay(fs.readFileSync(f, 'latin1'));
    assert.deepStrictEqual(again.o.c.SettingsPanel.Size, { w: 400, h: 600 });
});

// ── Party presence (leave notices, time-outs, no history replay) ────────────
const { isLeaveNotice, MEMBER_TIMEOUT_MS } = require('../src/main/overlay');
const stateMsg = (name, hp, extra = '') => { const d = new PMD(); d.PlayerName = name; d.HealthPercent = hp; const j = d.toJson(); return extra ? j.slice(0, -1) + extra + '}' : j; };
const names = (o) => o._partyGrid.Panels.map(p => p.Data.PlayerName);

test('drag-nub buttons are gone; title strip closes the gap', () => {
    for (const n of ['MainButton', 'Button3', 'Button4', 'Button5', 'Button8']) assert.strictEqual(layout.controls[n], undefined, n);
    assert.strictEqual(layout.controls.Button1.props.Location.x, 2);
    assert.strictEqual(layout.controls.Button6.props.Location.x, 27);
    const { o } = makeOverlay(FULL_INI);
    const start = o.c.SettingsPanel.Location;
    o.Movable_MouseDown('move:SettingsPanel');
    o.MouseMoveFrom('move:SettingsPanel', { x: 100, y: 100 });
    o.MouseMoveFrom('move:SettingsPanel', { x: 150, y: 120 });
    o.Movable_MouseUp('move:SettingsPanel');
    assert.deepStrictEqual(o.c.SettingsPanel.Location, { x: start.x + 50, y: start.y + 20 });
});
test('leave notice is a normal state message plus "Leaving": true, and old parsers still accept it', () => {
    const n = stateMsg('Bob', 0.5, ',"Leaving":true');
    assert.ok(isLeaveNotice(n));
    assert.ok(!isLeaveNotice(stateMsg('Bob', 0.5)));
    assert.strictEqual(PMD.tryFromJson(n).PlayerName, 'Bob');      // unknown member ignored, like System.Text.Json
});
test('a batch applies only each player\'s newest state, skips stale history, honours leave notices', () => {
    const { o } = makeOverlay(FULL_INI);
    const t = Date.UTC(2026, 10, 27, 12, 0, 0);
    o.DispatchBatch([
        { text: stateMsg('Ghost', 0.9), createdAt: t - 600000 },               // 10 min old: left long ago
        { text: stateMsg('Alice', 0.1), createdAt: t - 9000 },
        { text: stateMsg('Alice', 0.2), createdAt: t - 6000 },
        { text: stateMsg('Bob', 0.7), createdAt: t - 5000 },
        { text: stateMsg('Alice', 0.3), createdAt: t - 3000 },
        { text: stateMsg('Carl', 0.4), createdAt: t - 4000 },
        { text: stateMsg('Carl', 0.4, ',"Leaving":true'), createdAt: t - 1000 },
    ], t);
    assert.deepStrictEqual(names(o), ['osuser', 'Alice', 'Bob']);
    assert.strictEqual(o._partyGrid.GetPanelByName('Alice').Data.HealthPercent, 0.3);
});
test('members who go silent are removed after the timeout; a leave notice removes at once; self is never removed', () => {
    const { o } = makeOverlay(FULL_INI);
    o.DispatchBatch([{ text: stateMsg('Alice', 1), createdAt: null }, { text: stateMsg('Bob', 1), createdAt: null }], null);
    const now = Date.now();
    o._partyGrid.GetPanelByName('Bob').lastSeen = now;
    o.ExpireSilentMembers(now + MEMBER_TIMEOUT_MS - 1000);
    assert.deepStrictEqual(names(o), ['osuser', 'Alice', 'Bob']);
    o._partyGrid.GetPanelByName('Bob').lastSeen = now + MEMBER_TIMEOUT_MS;
    o.ExpireSilentMembers(now + MEMBER_TIMEOUT_MS + 2000);
    assert.deepStrictEqual(names(o), ['osuser', 'Bob']);
    o.DispatchBatch([{ text: stateMsg('Bob', 1, ',"Leaving":true'), createdAt: null }], null);
    assert.deepStrictEqual(names(o), ['osuser']);
    o.ExpireSilentMembers(now + 10 * MEMBER_TIMEOUT_MS);
    assert.deepStrictEqual(names(o), ['osuser']);
});
test('leaving clears the party and sends a leave notice; closing sends one too', async () => {
    const posted = [];
    const { o } = makeOverlay(FULL_INI);
    const fake = { isJoined: true, postMessageAsync: async (m) => { posted.push(m); return true; } };
    o.NetworkClient = fake;
    o.DispatchBatch([{ text: stateMsg('Alice', 1), createdAt: null }], null);
    o.btnLeave_Click();
    await new Promise(r => setImmediate(r));
    assert.deepStrictEqual(names(o), ['osuser']);
    assert.ok(isLeaveNotice(posted[0]));
    assert.strictEqual(o.NetworkClient.isJoined, false);
    let exited = false;
    o.platform.exit = () => { exited = true; };
    o.NetworkClient = fake;
    await o.Button7_Click();
    assert.ok(exited);
    assert.strictEqual(posted.length, 2);
});
