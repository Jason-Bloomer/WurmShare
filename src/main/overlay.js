/*
 * overlay.js - port of Form1.vb (Public Class WurmShare_Overlay)
 * ===========================================================================
 * This is the application logic, kept as close to the VB source as possible:
 * same members, same order of operations, same timers, same log parsing,
 * same network flow, same INI keys - including the original's quirks (see
 * PARITY.md, "Pre-existing quirks preserved"). Platform-specific work
 * (screen capture, windows, HTTP, dialogs) is injected through `platform`.
 * ===========================================================================
 */
'use strict';
const path = require('path');
const fs = require('fs');
const VB = require('../shared/vb');
const PartyMemberData = require('../shared/party-member-data');
const BarAnalysis = require('../shared/bar-analysis');
const Layouts = require('../shared/layouts');
const { SecureChannelClient } = require('../shared/secure-channel');
const { IniFile } = require('../shared/ini');
const { FormModel } = require('./winforms-model');
const { LogStreamer } = require('./log-streamer');
const { GRABBER_PANEL, MIN_SIZE, SIZE_KEYS } = require('../shared/layout-augment');

const NL = '\r\n';                         // Environment.NewLine on Windows
const DotNetJson = require('../shared/dotnet-json');

// ── Party presence (added in the Electron port - see PARITY.md §2b) ─────────
/** A member who sends nothing for this long (while we ARE receiving) has left: remove them. */
const MEMBER_TIMEOUT_MS = 15000;
/** Pages fetched back-to-back in one tick when a backlog is waiting (older servers). */
const MAX_CATCHUP_PAGES = 25;
/** How long closing/leaving waits for the "leaving" notice to reach the server. */
const LEAVE_NOTICE_TIMEOUT_MS = 2500;

/** A leave notice is a normal state message with an extra  "Leaving": true  member. Older
 *  clients ignore the unknown member, so it stays fully wire-compatible. */
function isLeaveNotice(text) {
    try {
        const root = DotNetJson.parse(text);
        if (root.t !== 'obj') return false;
        return root.entries.some(([k, v]) => VB.equalsOrdinalIgnoreCase(DotNetJson.decodeString(k), 'Leaving') && v.t === 'bool' && v.v === true);
    } catch (_) { return false; }
}
function withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}
const WHITE = [255, 255, 255];

/** System.Windows.Forms.Timer: Start() on a running timer does not restart it. */
class WinTimer {
    constructor(interval, tick) { this.Interval = interval; this.tick = tick; this.handle = null; }
    get Enabled() { return this.handle !== null; }
    Start() { if (!this.handle) this.handle = setInterval(() => { try { this.tick(); } catch (e) { console.error(e); } }, this.Interval); }
    Stop() { if (this.handle) { clearInterval(this.handle); this.handle = null; } }
}

/** One PartySubPanel: its bound data object + Visible flag. */
class SubPanel {
    constructor(grid) { this.grid = grid; this.data = new PartyMemberData(); this.visible = true; this.lastSeen = Date.now(); }
    get Data() { return this.data; }
    SetData(d) { this.data = d; this.Invalidate(); }
    PreferredHeight() { return Layouts.preferredHeight(this.data); }
    AutoResizeHeight() { this.grid.Reflow(); }
    Invalidate() { this.grid.invalidate(); }
    get Visible() { return this.visible; }
    set Visible(v) { this.visible = !!v; this.grid.invalidate(); }
    UpdateCombatStatus(f) { this.data.IsInCombat = f; this.Invalidate(); }
    UpdateStunnedStatus(f) { this.data.IsStunned = f; this.Invalidate(); }
    UpdateEncumberedStatus(f) { this.data.IsEncumbered = f; this.Invalidate(); }
    UpdateHealthStamina(h, s) { this.data.HealthPercent = h; this.data.StaminaPercent = s; this.Invalidate(); }
    UpdateWater(w) { this.data.WaterPercent = w; this.Invalidate(); }
    UpdateFood(f) { this.data.FoodPercent = f; this.Invalidate(); }
    UpdateSustenance(w, f) { this.data.WaterPercent = w; this.data.FoodPercent = f; this.Invalidate(); }
    UpdateFavorPercent(p) { this.data.FavorPercent = p; this.Invalidate(); }
    UpdateFavorVisibility(v) { const changed = this.data.FavorEnabled !== v; this.data.FavorEnabled = v; if (changed) this.AutoResizeHeight(); this.Invalidate(); }
    ShowActionBar(label, p = 0.0) { this.data.ActionLabel = label; this.data.ActionPercent = p; this.data.ActionBarVisible = true; this.AutoResizeHeight(); this.Invalidate(); }
    UpdateActionProgress(p) { this.data.ActionPercent = p; this.Invalidate(); }
    HideActionBar() { this.data.ActionBarVisible = false; this.AutoResizeHeight(); this.Invalidate(); }
    SelectNumpadCell(k) { this.data.SelectedNumpadKey = k; this.Invalidate(); }
    GetSelectedNumpadCell() { return this.data.SelectedNumpadKey; }
    UpdateCombatStance(s) { this.data.CombatStance = s; this.Invalidate(); }
    UpdateShelterDirection(s) { this.data.ShelterDirection = s; this.Invalidate(); }
    TriggerCooldown(sec) { this.data.CooldownTotalMs = VB.cintDouble(sec * 1000); this.data.CooldownRemainingMs = this.data.CooldownTotalMs; this.data.CooldownActive = true; this.Invalidate(); }
    TickCooldown(ms) {
        if (!this.data.CooldownActive) return false;
        this.data.CooldownRemainingMs -= ms;
        if (this.data.CooldownRemainingMs <= 0) { this.data.CooldownRemainingMs = 0; this.data.CooldownActive = false; this.Invalidate(); return false; }
        this.Invalidate(); return true;
    }
    CancelCooldown() { this.data.CooldownActive = false; this.data.CooldownRemainingMs = 0; this.Invalidate(); }
}

/** PartyGridPanel - membership + Columns; layout itself happens in the renderer (Layouts.reflow). */
class PartyGrid {
    constructor(onInvalidate) { this.panels = []; this._columns = 4; this.CellSpacing = 6; this.onInvalidate = onInvalidate; }
    get Columns() { return this._columns; }
    set Columns(v) { this._columns = Math.max(1, v); this.Reflow(); }
    get Panels() { return this.panels; }
    get MemberCount() { return this.panels.length; }
    invalidate() { this.onInvalidate(); }
    Reflow() { this.onInvalidate(); }
    AddMember(playerName = 'Player') {
        const p = new SubPanel(this);
        p.data.PlayerName = playerName;
        this.panels.push(p);
        this.Reflow();
        return p;
    }
    RemoveMemberAt(i) { if (i < 0 || i >= this.panels.length) return; this.panels.splice(i, 1); this.Reflow(); }
    ClearMembers() { this.panels = []; this.Reflow(); }
    SetMembers(names) { this.ClearMembers(); for (const n of names) this.AddMember(n); }
    GetPanel(i) { return (i < 0 || i >= this.panels.length) ? null : this.panels[i]; }
    GetPanelByName(name) {
        if (!name) return null;
        for (const p of this.panels) if (p.data && VB.equalsOrdinalIgnoreCase(p.data.PlayerName, name)) return p;
        return null;
    }
    IndexOfName(name) {
        if (!name) return -1;
        for (let i = 0; i < this.panels.length; i++) if (this.panels[i].data && VB.equalsOrdinalIgnoreCase(this.panels[i].data.PlayerName, name)) return i;
        return -1;
    }
    FindOrAddMember(name) { return this.GetPanelByName(name) || this.AddMember(name); }
    RemoveMemberByName(name) { const i = this.IndexOfName(name); if (i < 0) return false; this.RemoveMemberAt(i); return true; }
}

class WurmShareOverlay {
    /**
     * @param platform  see main.js createPlatform()
     * @param layout    parsed layout.json
     */
    constructor(platform, layout) {
        this.platform = platform;
        this.layout = layout;
        this.form = new FormModel(layout, (n, p, v) => platform.controlChanged(n, p, v));
        this.c = this.form.controls;
        // Designer default GamePath is the Windows standalone path; elsewhere use the platform's.
        if (platform.defaultGamePaths && this.c.GamePathTextBox._text === 'C:\\Program Files\\Wurm Online\\') {
            this.c.GamePathTextBox._text = platform.defaultGamePaths.standalone;
        }

        this.CooldownTickMs = 50;
        this._cooldownTimer = new WinTimer(this.CooldownTickMs, () => this._cooldownTimer_Tick());
        this.LogScanTick = new WinTimer(layout.controls.LogScanTick.props.Interval, () => this.LogScanTick_Tick());
        this.NetworkTimer = new WinTimer(layout.controls.NetworkTimer.props.Interval, () => this.NetworkTimer_Tick());

        // LOG-PARSING VARS
        this.currentdate = new Date();       // captured once at construction, like the VB field initialiser
        this.EventLogfile = '';
        this.CombatLogfile = '';
        this._eventStreamer = new LogStreamer();
        this._combatStreamer = new LogStreamer();

        // GUI/MISC VARS (drag state)
        this.Go = false; this.LeftSet = false; this.TopSet = false;
        this.OffLeft = 0; this.OffTop = 0;

        this.API_Client_Version = '1.1.0';
        this.API_Available_Version = '';
        this.API_Update_Required = false;
        this.PassesWithoutCombat = 0;

        this.NetworkClient = new SecureChannelClient('https://wurmmaps.xyz/WurmShare', { fetch: platform.fetch });
        this._selfData = null;
        this.SelfSubPanelDisplay = null;
        this._networkTickBusy = false;
        this._logTickBusy = false;

        this._captureSurface = null;
        this.CaptureChannelSpread = 22;
        this.CaptureAbsoluteFloor = 65;

        this.ini = new IniFile({ codePage: platform.iniCodePage });
        this.settingsFile = platform.settingsFile;

        this._wireHandlers();
    }

    // ── "Handles" clauses ───────────────────────────────────────────────────
    _wireHandlers() {
        const c = this.c;
        const safe = (fn) => (...a) => this._guard(() => fn.apply(this, a));
        c.BaseHealthStaminaHeightSelector.on('ValueChanged', safe(this.BaseHealthStaminaHeightSelector_ValueChanged));
        c.BaseFavorHeightSelector.on('ValueChanged', safe(this.BaseFavorHeightSelector_ValueChanged));
        c.BaseFoodWaterHeightSelector.on('ValueChanged', safe(this.BaseFoodWaterHeightSelector_ValueChanged));
        c.UpdateButton1.on('Click', safe(this.UpdateButton1_Click));
        c.UpdateButton2.on('Click', safe(this.UpdateButton2_Click));
        c.CheckBox1.on('CheckedChanged', safe(this.CheckBox1_CheckedChanged));
        c.Button1.on('Click', safe(this.Button1_Click));
        c.Button2.on('Click', safe(this.Button2_Click));
        c.CharacterNameTextBox.on('TextChanged', safe(this.CharacterNameTextBox_TextChanged));
        c.RadioButton1.on('CheckedChanged', safe(this.RadioButton1_CheckedChanged));
        c.RadioButton2.on('CheckedChanged', safe(this.RadioButton2_CheckedChanged));
        c.NumericUpDown1.on('ValueChanged', safe(this.NumericUpDown1_ValueChanged));
        c.btnHost.on('Click', () => this.btnHost_Click());
        c.btnJoin.on('Click', () => this.btnJoin_Click());
        c.btnLeave.on('Click', () => this.btnLeave_Click());
        c.Button6.on('Click', safe(this.Button6_Click));
        c.Button7.on('Click', safe(this.Button7_Click));
        c.UpdateNotifDismissButton.on('Click', safe(this.UpdateNotifDismissButton_Click));
        c.CheckBox2.on('CheckedChanged', safe(this.CheckBox2_CheckedChanged));
        // Close buttons added to the panels (see layout-augment.js)
        c.SettingsCloseButton.on('Click', safe(this.SettingsCloseButton_Click));
        c.DebugCloseButton.on('Click', safe(this.DebugCloseButton_Click));
        c.QuickStartCloseButton.on('Click', safe(this.QuickStartCloseButton_Click));
    }

    /** Unhandled exceptions on the UI thread -> WinForms "Unhandled exception" dialog. */
    _guard(fn) {
        try { return fn(); }
        catch (e) { this.platform.unhandledException(e); }
    }

    // ── Form Initialization Functions ───────────────────────────────────────
    WurmShare_Load() {
        this.c.MasterPanelTitle.Text = 'WurmShare - v' + this.API_Client_Version;
        this.InitPartySystem();
        this.SetDefaultPanelPositions();
        this.LoadAllUserSettings();
    }

    SetDefaultPanelPositions() {
        const primary = this.platform.primaryScreenBounds();
        const o = this.platform.formOrigin();
        const cx = primary.x + Math.trunc(primary.width / 2) - o.x;
        const cy = primary.y + Math.trunc(primary.height / 2) - o.y;
        for (const n of ['MasterPanel', 'SettingsPanel', 'DebugPanel', 'QuickStartGuidePanel', 'UpdateNotifPanel']) {
            const p = this.c[n];
            p.setLocation(cx - Math.trunc(p.Width / 2), cy - Math.trunc(p.Height / 2));
        }
        const cs = this._captureSurface;
        this._csSetLocation((cx - Math.trunc(cs.width / 2)) - 400, cy - Math.trunc(cs.height / 2));
    }

    InitPartySystem() {
        this._partyGrid = new PartyGrid(() => this.platform.partyInvalidated());
        this._partyGrid.Columns = 1;
        this._cooldownTimer.Start();
        this.SetupSelf();
        this.SetupSelfCaptureSurface();
        this.SelfSubPanelDisplay = this.AddPartyMember('Self');
        this.SelfSubPanelDisplay.SetData(this._selfData);
    }

    SetupSelfCaptureSurface() {
        const cs = Layouts.newCaptureSurface();
        cs.height = Layouts.basePanelHeight(cs);
        this._captureSurface = cs;
        cs.x = 10; cs.y = 10;
        Layouts.setSize(cs, 200, cs.height);
        cs.visible = false;
        this.ApplyBarBaseHeightSelectors();
        this._csChanged();
    }

    ApplyBarBaseHeightSelectors() {
        if (!this._captureSurface) return;
        Layouts.setBase(this._captureSurface, 'baseHpStam', VB.cintDouble(this.c.BaseHealthStaminaHeightSelector.Value));
        Layouts.setBase(this._captureSurface, 'baseFavor', VB.cintDouble(this.c.BaseFavorHeightSelector.Value));
        Layouts.setBase(this._captureSurface, 'baseFoodWater', VB.cintDouble(this.c.BaseFoodWaterHeightSelector.Value));
        this._csChanged();
    }
    BaseHealthStaminaHeightSelector_ValueChanged() {
        if (this._captureSurface) { Layouts.setBase(this._captureSurface, 'baseHpStam', VB.cintDouble(this.c.BaseHealthStaminaHeightSelector.Value)); this._csChanged(); }
    }
    BaseFavorHeightSelector_ValueChanged() {
        if (this._captureSurface) { Layouts.setBase(this._captureSurface, 'baseFavor', VB.cintDouble(this.c.BaseFavorHeightSelector.Value)); this._csChanged(); }
    }
    BaseFoodWaterHeightSelector_ValueChanged() {
        if (this._captureSurface) { Layouts.setBase(this._captureSurface, 'baseFoodWater', VB.cintDouble(this.c.BaseFoodWaterHeightSelector.Value)); this._csChanged(); }
    }

    SetupSelf() {
        this._selfData = new PartyMemberData();
        this._selfData.PlayerName = this.ResolveInitialSelfName();
    }
    ResolveInitialSelfName() {
        const t = this.c.CharacterNameTextBox.Text;
        if (t && t.trim() !== '') return t.trim();
        const u = this.platform.userName;
        if (u && u.trim() !== '') return u;
        return 'Self';
    }

    // ── Capture surface helpers (CaptureSurfacePanel instance) ──────────────
    _csChanged() { this.platform.captureSurfaceChanged(Object.assign({}, this._captureSurface)); }
    _csSetLocation(x, y) { this._captureSurface.x = Math.trunc(x); this._captureSurface.y = Math.trunc(y); this._csChanged(); }
    _csSetSize(w, h) { Layouts.setSize(this._captureSurface, w, h); this._csChanged(); }
    _csSetFavorVisible(v) { Layouts.setFavorVisible(this._captureSurface, v); this._csChanged(); }
    _csSetVisible(v) { this._captureSurface.visible = v; this._csChanged(); }

    // ── Configuration File Functions ────────────────────────────────────────
    GetIniValue(section, key, filename, defaultValue = '') {
        const v = this.ini.getPrivateProfileString(section, key, defaultValue, filename);
        return v.length > 0 ? v : defaultValue;
    }
    SetIniValue(section, key, filename, value = '') {
        try { this.ini.writePrivateProfileString(section, key, String(value), filename); return true; }
        catch (_) { return false; }
    }

    LoadAllUserSettings() {
        const file = this.settingsFile;
        const c = this.c;
        if (fs.existsSync(file)) {
            try {
                const g = (k) => this.GetIniValue('Application', k, file);
                const US_server = g('Server');
                const US_password = g('Password');
                const US_gamever = g('GameVer');
                const US_gamepath = g('GamePath');
                const US_character = g('Character');
                const US_favor = g('Favor');
                const US_columns = g('DisplayColumns');
                // "Dim x As Integer = GetIniValue(...)" - implicit CInt(String); "" throws.
                const I = (k) => VB.cintString(g(k));
                const PL_Main_X = I('PL_Main_X'), PL_Main_Y = I('PL_Main_Y');
                const PS_Main_X = I('PS_Main_X'), PS_Main_Y = I('PS_Main_Y');
                const PL_Settings_X = I('PL_Settings_X'), PL_Settings_Y = I('PL_Settings_Y');
                const PL_Debug_X = I('PL_Debug_X'), PL_Debug_Y = I('PL_Debug_Y');
                const PL_QuickStart_X = I('PL_QuickStart_X'), PL_QuickStart_Y = I('PL_QuickStart_Y');
                const PL_CaptureSurface_X = I('PL_CaptureSurface_X'), PL_CaptureSurface_Y = I('PL_CaptureSurface_Y');
                const PS_CaptureSurface_X = I('PS_CaptureSurface_X'), PS_CaptureSurface_Y = I('PS_CaptureSurface_Y');
                const PBH_CaptureSurface_HS = I('PBH_CaptureSurface_HS');
                const PBH_CaptureSurface_F = I('PBH_CaptureSurface_F');
                const PBH_CaptureSurface_WF = I('PBH_CaptureSurface_WF');

                c.ServerAddressBox.Text = US_server;
                c.txtPassword.Text = US_password;
                if (US_gamever === 'Standalone') { c.RadioButton1.Checked = true; c.RadioButton2.Checked = false; }
                else { c.RadioButton1.Checked = false; c.RadioButton2.Checked = true; }
                c.GamePathTextBox.Text = US_gamepath;
                c.CharacterNameTextBox.Text = US_character;
                if (US_favor === 'Enabled') { c.CheckBox1.Checked = true; this._csSetFavorVisible(true); }
                else { c.CheckBox1.Checked = false; this._csSetFavorVisible(false); }
                c.NumericUpDown1.Value = VB.cintString(US_columns);
                if (PL_Main_X > 0 && PL_Main_Y > 0) c.MasterPanel.setLocation(PL_Main_X, PL_Main_Y);
                if (PS_Main_X > 0 && PS_Main_Y > 0) c.MasterPanel.setSize(PS_Main_X, PS_Main_Y);
                if (PL_Settings_X > 0 && PL_Settings_Y > 0) c.SettingsPanel.setLocation(PL_Settings_X, PL_Settings_Y);
                if (PL_Debug_X > 0 && PL_Debug_Y > 0) c.DebugPanel.setLocation(PL_Debug_X, PL_Debug_Y);
                if (PL_QuickStart_X > 0 && PL_QuickStart_Y > 0) c.QuickStartGuidePanel.setLocation(PL_QuickStart_X, PL_QuickStart_Y);
                if (PL_CaptureSurface_X > 0 && PL_CaptureSurface_Y > 0) this._csSetLocation(PL_CaptureSurface_X, PL_CaptureSurface_Y);
                if (PS_CaptureSurface_X > 0 && PS_CaptureSurface_Y > 0) this._csSetSize(PS_CaptureSurface_X, PS_CaptureSurface_Y);
                if (PBH_CaptureSurface_HS > 0) c.BaseHealthStaminaHeightSelector.Value = PBH_CaptureSurface_HS;
                if (PBH_CaptureSurface_F > 0) c.BaseFavorHeightSelector.Value = PBH_CaptureSurface_F;
                if (PBH_CaptureSurface_WF > 0) c.BaseFoodWaterHeightSelector.Value = PBH_CaptureSurface_WF;
            } catch (ex) {
                this.SaveAllUserSettings();
            }
            this.LoadPanelSizes();
        } else {
            this.SaveAllUserSettings();
        }
    }

    /**
     * Sizes of the panels that became resizable in the Electron port. Read separately and
     * tolerantly, so an INI written by the original client (which lacks these keys) still
     * loads normally.
     */
    LoadPanelSizes() {
        for (const [panel, [kx, ky]] of Object.entries(SIZE_KEYS)) {
            let w, h;
            try {
                w = VB.cintString(this.GetIniValue('Application', kx, this.settingsFile));
                h = VB.cintString(this.GetIniValue('Application', ky, this.settingsFile));
            } catch (_) { continue; }
            const min = MIN_SIZE[panel];
            if (w >= min.w && h >= min.h) this.c[panel].setSize(w, h);
        }
    }

    SaveAllUserSettings() {
        const c = this.c, file = this.settingsFile, cs = this._captureSurface;
        const US_gamever = c.RadioButton1.Checked === true ? 'Standalone' : 'Steam';
        const US_favor = c.CheckBox1.Checked === true ? 'Enabled' : 'Disabled';
        const US_columns = VB.cstrDecimal(c.NumericUpDown1.Value);
        const S = (k, v) => this.SetIniValue('Application', k, file, v);
        try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch (_) { /* ignore */ }
        S('Server', c.ServerAddressBox.Text);
        S('Password', c.txtPassword.Text);
        S('GameVer', US_gamever);
        S('GamePath', c.GamePathTextBox.Text);
        S('Character', c.CharacterNameTextBox.Text);
        S('Favor', US_favor);
        S('DisplayColumns', US_columns);
        S('PL_Main_X', c.MasterPanel.Left); S('PL_Main_Y', c.MasterPanel.Top);
        S('PS_Main_X', c.MasterPanel.Width); S('PS_Main_Y', c.MasterPanel.Height);
        S('PL_Settings_X', c.SettingsPanel.Left); S('PL_Settings_Y', c.SettingsPanel.Top);
        S('PL_Debug_X', c.DebugPanel.Left); S('PL_Debug_Y', c.DebugPanel.Top);
        S('PL_QuickStart_X', c.QuickStartGuidePanel.Left); S('PL_QuickStart_Y', c.QuickStartGuidePanel.Top);
        S('PL_CaptureSurface_X', cs.x); S('PL_CaptureSurface_Y', cs.y);
        S('PS_CaptureSurface_X', cs.width); S('PS_CaptureSurface_Y', cs.height);
        S('PBH_CaptureSurface_HS', VB.cintDouble(c.BaseHealthStaminaHeightSelector.Value));
        S('PBH_CaptureSurface_F', VB.cintDouble(c.BaseFavorHeightSelector.Value));
        S('PBH_CaptureSurface_WF', VB.cintDouble(c.BaseFoodWaterHeightSelector.Value));
        for (const [panel, [kx, ky]] of Object.entries(SIZE_KEYS)) { S(kx, c[panel].Width); S(ky, c[panel].Height); }
    }

    // ── Update Functions ────────────────────────────────────────────────────
    async CheckForUpdates(server_url) {
        const UpdateCheckCurrent = (await this.API_Request('ver', server_url)).replace(/"/g, '').trim();
        if (UpdateCheckCurrent === '') return;
        const parts = (s) => {
            const p = s.split('.');
            const n = [0, 0, 0];
            for (let i = 0; i < 3 && i < p.length; i++) { const t = p[i].trim(); if (/^[+-]?\d+$/.test(t) && Math.abs(Number(t)) <= 2147483647) n[i] = Number(t); }
            return n;
        };
        const [latMajor, latMinor, latPatch] = parts(UpdateCheckCurrent);
        const [selfMajor, selfMinor, selfPatch] = parts(this.API_Client_Version);
        const clientAtOrAhead = (selfMajor > latMajor) ||
            (selfMajor === latMajor && selfMinor > latMinor) ||
            (selfMajor === latMajor && selfMinor === latMinor && selfPatch >= latPatch);
        if (clientAtOrAhead) return;

        this.API_Available_Version = UpdateCheckCurrent;
        const UpdateCheckMinimum = (await this.API_Request('minver', server_url)).replace(/"/g, '').trim();
        const [minMajor, minMinor, minPatch] = parts(UpdateCheckMinimum);
        const forceupdflag = (minMajor > selfMajor) ||
            (minMajor === selfMajor && minMinor > selfMinor) ||
            (minMajor === selfMajor && minMinor === selfMinor && minPatch > selfPatch);
        if (forceupdflag) {
            this.RequireUpdate();
        } else {
            this._centerUpdateNotif();
            this.c.UpdateButton1.Visible = true;
            this.c.UpdateButton2.Visible = true;
            this.c.UpdateNotifText.Text = 'An update (Version ' + this.API_Available_Version + ') for WurmShare is available, but not required. Download?';
            this.c.UpdateNotifPanel.Visible = true;
        }
    }
    _centerUpdateNotif() {
        const v = this.platform.virtualScreenSize();
        const p = this.c.UpdateNotifPanel;
        // New Point(Double, Double) -> CInt (banker's rounding)
        p.setLocation(VB.cintDouble(v.width / 2 - p.Width / 2), VB.cintDouble(v.height / 2 - p.Height / 2));
    }
    RequireUpdate() {
        this.API_Update_Required = true;
        this.c.UpdateNotifSubPanel.BackColor = [48, 16, 16];
        this._centerUpdateNotif();
        this.c.UpdateButton1.Visible = true;
        this.c.UpdateButton2.Visible = false;
        this.c.UpdateNotifText.Text = 'An update (Version ' + this.API_Available_Version + ') for WurmShare is required. Download?';
        this.c.UpdateNotifPanel.Visible = true;
    }

    UpdateButton1_Click() {
        if (this.API_Available_Version === '' || this.API_Available_Version === null) {
            this.AddEvent('[net] Failed to get newest version number from server.');
        } else {
            this.platform.selfUpdate(this.API_Available_Version, (msg) => this.AddEvent(msg));
        }
    }
    UpdateButton2_Click() { this.platform.openExternal('https://github.com/Jason-Bloomer/WurmShare/releases/'); }

    /** Version API request (WebRequest.GetResponse + ReadToEnd). */
    async API_Request(reqtype, addr) {
        let requestUrl = null;
        if (reqtype === 'ver') requestUrl = addr + '/version.php/version?';
        if (reqtype === 'minver') requestUrl = addr + '/version.php/minversion?';
        try {
            return await this.platform.webRequestGetString(requestUrl);
        } catch (ex) {
            this.AddEvent('[net] Error when making API request: ' + ex.message);
            return '';
        }
    }

    // ── Party Member Management ─────────────────────────────────────────────
    AddPartyMember(name) { return this._partyGrid.AddMember(name); }
    RemovePartyMember(index) { this._partyGrid.RemoveMemberAt(index); }
    ClearParty() { this._partyGrid.ClearMembers(); }
    GetMemberPanel(index) { return this._partyGrid.GetPanel(index); }
    get PartySize() { return this._partyGrid.MemberCount; }

    // ── PictureBox UI Control Click&Drag Functions ──────────────────────────
    /** source: 'move:<Panel>' (drag anywhere) | '<Panel>ResizeGrabber' | 'cs:box' */
    Movable_MouseDown(source) { this.Go = true; }
    Movable_MouseUp(source) { this.Go = false; this.LeftSet = false; this.TopSet = false; }

    /** Dispatches to the VB MouseMove handler wired to `source`. pt = cursor (screen DIP). */
    MouseMoveFrom(source, pt) {
        if (source.startsWith('move:')) return this._dragPanel(this.c[source.slice(5)], pt);
        if (GRABBER_PANEL[source]) return this.Panel_Resize(this.c[GRABBER_PANEL[source]], pt);
        if (source === 'cs:box') return this._dragCaptureSurface(pt);
    }
    _dragPanel(panel, pt) {
        if (!this.Go) return;
        const o = this.platform.formOrigin();
        const HoldLeft = pt.x - o.x, HoldTop = pt.y - o.y;
        if (!this.TopSet) { this.OffTop = HoldTop - panel.Top; this.TopSet = true; }
        if (!this.LeftSet) { this.OffLeft = HoldLeft - panel.Left; this.LeftSet = true; }
        panel.setLocation(HoldLeft - this.OffLeft, HoldTop - this.OffTop);
    }
    _dragCaptureSurface(pt) {
        if (!this.Go) return;
        const o = this.platform.formOrigin(), cs = this._captureSurface;
        const HoldLeft = pt.x - o.x, HoldTop = pt.y - o.y;
        if (!this.TopSet) { this.OffTop = HoldTop - cs.y; this.TopSet = true; }
        if (!this.LeftSet) { this.OffLeft = HoldLeft - cs.x; this.LeftSet = true; }
        this._csSetLocation(HoldLeft - this.OffLeft, HoldTop - this.OffTop);
    }
    /**
     * Resize grabber: the panel's bottom-right corner follows the cursor.
     * (The original Movable_Panel_Resize subtracted the form-relative Left from the *screen* X,
     * which collapsed the width to ~0 whenever a monitor sits left of the primary one. Fixed.)
     */
    Panel_Resize(panel, pt) {
        if (!this.Go) return;
        const o = this.platform.formOrigin();
        const min = MIN_SIZE[panel.name] || { w: 1, h: 1 };
        const w = Math.max(min.w, (pt.x - o.x) - panel.Left);
        const h = Math.max(min.h, (pt.y - o.y) - panel.Top);
        panel.setSize(w, h);
    }
    Movable_Panel_Resize(pt) { this.Panel_Resize(this.c.MasterPanel, pt); }

    // CaptureSurfacePanel resize nub (left button only)
    CaptureNub_MouseDown(pt, button) {
        if (button !== 0) return;
        this._resizing = true;
        this._resizeAnchor = pt;
        this._resizeStart = { w: this._captureSurface.width, h: this._captureSurface.height };
    }
    CaptureNub_MouseMove(pt) {
        if (!this._resizing) return;
        const cs = this._captureSurface;
        let newWidth = this._resizeStart.w + (pt.x - this._resizeAnchor.x);
        let newHeight = this._resizeStart.h + (pt.y - this._resizeAnchor.y);
        if (newWidth < Layouts.MinimumPanelWidth) newWidth = Layouts.MinimumPanelWidth;
        const minH = Layouts.minimumPanelHeight(cs);
        if (newHeight < minH) newHeight = minH;
        if (newWidth !== cs.width || newHeight !== cs.height) this._csSetSize(newWidth, newHeight);
    }
    CaptureNub_MouseUp(button) { if (button !== 0) return; this._resizing = false; }

    // ── Screen Capture Binding ──────────────────────────────────────────────
    /** Screen rectangles (DIP) of the four capture boxes - RectangleToScreen(ClientRectangle). */
    captureRects() {
        const cs = this._captureSurface, o = this.platform.formOrigin();
        const L = Layouts.captureSurfaceLayout(cs);
        const abs = (r) => ({ x: o.x + cs.x + r.x, y: o.y + cs.y + r.y, w: r.w, h: r.h });
        return { hpStam: abs(L.hpStam), favor: abs(L.favor), water: abs(L.water), food: abs(L.food) };
    }

    async SampleSelfBars() {
        if (!this._selfData) return;
        const rects = this.captureRects();
        const wanted = ['hpStam', 'favor', 'water', 'food'].filter(k => rects[k].w > 0 && rects[k].h > 0);
        let bitmaps = {};
        try { bitmaps = await this.platform.captureRegions(wanted.map(k => [k, rects[k]])); }
        catch (e) { bitmaps = {}; }

        // HP / Stamina from one compound bar
        const hp = bitmaps.hpStam;
        if (hp && hp.width > 0 && hp.height > 0) {
            const r = BarAnalysis.analyseHpStamBar(hp, this.CaptureChannelSpread, 3, 3, this.CaptureAbsoluteFloor);
            this._selfData.StaminaPercent = r.Stamina;
            this._selfData.HealthPercent = r.Health;
        }
        const frac = (bmp) => (bmp && bmp.width > 0 && bmp.height > 0)
            ? BarAnalysis.analyseBarFill(bmp, this.CaptureChannelSpread, 3, 3, this.CaptureAbsoluteFloor) : -1.0;
        let v;
        v = frac(bitmaps.favor); if (v >= 0.0) this._selfData.FavorPercent = v;
        v = frac(bitmaps.water); if (v >= 0.0) this._selfData.WaterPercent = v;
        v = frac(bitmaps.food); if (v >= 0.0) this._selfData.FoodPercent = v;
    }

    // ── Log-Parsing Functions ───────────────────────────────────────────────
    EvtLogStreamer(file, rtb) {
        this._eventStreamer.stream(file, (read) => {
            rtb.appendText(NL + read);
            rtb.scrollToCaret();
            this.EventParser(read, rtb);
        });
    }

    EventParser(LineIn, StreamParent) {
        const sd = this._selfData;
        if (LineIn.includes('are now encumbered')) sd.IsEncumbered = true;
        else if (LineIn.includes('You may now move')) sd.IsEncumbered = false;
        else if (LineIn.includes('OUCH!')) { /* injury event */ }
        else if (LineIn.includes('throws you')) { /* thrown */ }
        else if (LineIn.includes('You will now fight')) {
            if (LineIn.includes('aggressively')) sd.CombatStance = 1;
            else if (LineIn.includes('normally')) sd.CombatStance = 2;
            else if (LineIn.includes('defensively')) sd.CombatStance = 3;
        }
    }

    CbtLogStreamer(file, rtb) {
        this._combatStreamer.stream(file, (read2) => {
            rtb.appendText(NL + read2);
            rtb.scrollToCaret();
            this.CombatParser(read2, rtb);
        });
    }

    CombatParser(LineIn, StreamParent) {
        const sd = this._selfData;
        const has = (s) => LineIn.includes(s);
        let AnyCombatAction = false;

        if (has('You aim to push') && has('over with your shield')) { AnyCombatAction = true; }
        else if (has('is sprawling on the ground')) { AnyCombatAction = true; sd.CooldownActive = true; sd.CooldownTotalMs = 20000; sd.CooldownRemainingMs = 20000; }
        else if (has('swiftly dodges your')) { AnyCombatAction = true; sd.CooldownActive = true; sd.CooldownTotalMs = 20000; sd.CooldownRemainingMs = 20000; }

        if (has('You try to move into position')) { AnyCombatAction = true; }
        else if (has('You move into position')) {
            AnyCombatAction = true;
            if (has('upper left parts')) sd.SelectedNumpadKey = 7;
            else if (has('upper parts')) sd.SelectedNumpadKey = 8;
            else if (has('upper right parts')) sd.SelectedNumpadKey = 9;
            else if (has('left parts')) sd.SelectedNumpadKey = 4;
            else if (has('center parts')) sd.SelectedNumpadKey = 5;
            else if (has('right parts')) sd.SelectedNumpadKey = 6;
            else if (has('lower left parts')) sd.SelectedNumpadKey = 1;
            else if (has('lower parts')) sd.SelectedNumpadKey = 2;
            else if (has('lower right parts')) sd.SelectedNumpadKey = 3;
        } else if (has('You fail to move into position')) { AnyCombatAction = true; }

        if (has('You prepare to shelter')) { AnyCombatAction = true; }
        else if (has('You shelter the')) {
            AnyCombatAction = true;
            if (has('upper parts')) sd.ShelterDirection = 1;
            else if (has('right parts')) sd.ShelterDirection = 2;
            else if (has('lower parts')) sd.ShelterDirection = 3;
            else if (has('right parts')) sd.ShelterDirection = 4;
        } else if (has('You still feel open')) { AnyCombatAction = true; }

        if (has('You open yourself to an attack')) { AnyCombatAction = true; }
        else if (has('pushes you over with')) { AnyCombatAction = true; sd.IsStunned = true; }
        else if (has('regain your bearings')) { AnyCombatAction = true; sd.IsStunned = false; }

        if (has('moves in to attack you')) AnyCombatAction = true;

        if (has('tries to move into position to target your')) AnyCombatAction = true;
        else if (has('targets your')) AnyCombatAction = true;

        // good events (inflicting damage)
        for (const s of ['You cut', 'You pierce', 'You maul', 'You hit', 'You kick', 'Your weapon', 'You burn',
            'You freeze', 'You grab', 'You hurt', 'You paint', 'You jam', 'You string', 'You doubly grind']) {
            if (has(s)) { AnyCombatAction = true; break; }
        }
        // bad events (receiving damage)
        for (const s of ['cuts you', 'pierces you', 'mauls you', 'hits you', 'kicks you', 'burns you', 'freezes you',
            'grabs you', 'hurts you', 'headbutts you', 'breathes you', 'paints you', 'jams you', 'strings you', 'doubly grinds you']) {
            if (has(s)) { AnyCombatAction = true; break; }
        }
        // up-set events (stuns / AOE)
        for (const s of ['is sprawling on the ground.', 'regains his bearings', 'regains her bearings', 'regain your bearings',
            'up to an easy attack', 'make a bad move', 'makes a circular powerful sweep', 'stuns you', 'pushes you over with',
            'You swiftly dodge a', 'You aim to push']) {
            if (has(s)) { AnyCombatAction = true; break; }
        }
        // Parries, blocks, misses
        for (const s of ['parry with your', 'parries with a', 'but you raise your shield and parry.', 'shield and parries.',
            'You miss with the', 'Your attack glances off']) {
            if (has(s)) { AnyCombatAction = true; break; }
        }

        if (AnyCombatAction) sd.IsInCombat = true;
        else if (this.PassesWithoutCombat >= 5) this.ResetCombatParameters();
        else this.PassesWithoutCombat = this.PassesWithoutCombat + 1;

        // Deselect all lines and reset color to white (insertion-point colour)
        StreamParent.setInsertionColor(WHITE);
    }

    AddEvent(Log1) {
        const t = this.c.NetCommsTextBox;
        t.Text = t.Text + NL + Log1;
    }

    // ── Cooldown Timer Tick ─────────────────────────────────────────────────
    _cooldownTimer_Tick() {
        for (const panel of this._partyGrid.Panels) {
            if (panel.Data.CooldownActive) panel.TickCooldown(this.CooldownTickMs);
        }
        if (this._selfData && this._selfData.CooldownActive) {
            this._selfData.CooldownRemainingMs -= this.CooldownTickMs;
            if (this._selfData.CooldownRemainingMs <= 0) {
                this._selfData.CooldownRemainingMs = 0;
                this._selfData.CooldownActive = false;
            }
        }
    }

    // ── High-Level Convenience API (by index) ───────────────────────────────
    UpdateMemberStats(i, health, stamina, water, food) { const p = this._partyGrid.GetPanel(i); if (!p) return; p.UpdateHealthStamina(health, stamina); p.UpdateSustenance(water, food); }
    ShowMemberAction(i, label, progress = 0.0) { const p = this._partyGrid.GetPanel(i); if (p) p.ShowActionBar(label, progress); }
    UpdateMemberAction(i, progress) { const p = this._partyGrid.GetPanel(i); if (p) p.UpdateActionProgress(progress); }
    HideMemberAction(i) { const p = this._partyGrid.GetPanel(i); if (p) p.HideActionBar(); }
    SetMemberNumpad(i, key) { const p = this._partyGrid.GetPanel(i); if (p) p.SelectNumpadCell(key); }
    TriggerMemberCooldown(i, sec) { const p = this._partyGrid.GetPanel(i); if (p) p.TriggerCooldown(sec); }
    CancelMemberCooldown(i) { const p = this._partyGrid.GetPanel(i); if (p) p.CancelCooldown(); }
    RenameMember(i, newName) { const p = this._partyGrid.GetPanel(i); if (!p) return; p.Data.PlayerName = newName; p.Invalidate(); }

    // ── High-Level Convenience API - By Name ────────────────────────────────
    UpdateMemberStatsByName(n, health, stamina, water, food) { const p = this._partyGrid.GetPanelByName(n); if (!p) return; p.UpdateHealthStamina(health, stamina); p.UpdateSustenance(water, food); }
    ShowMemberActionByName(n, label, progress = 0.0) { const p = this._partyGrid.GetPanelByName(n); if (p) p.ShowActionBar(label, progress); }
    UpdateMemberActionByName(n, progress) { const p = this._partyGrid.GetPanelByName(n); if (p) p.UpdateActionProgress(progress); }
    HideMemberActionByName(n) { const p = this._partyGrid.GetPanelByName(n); if (p) p.HideActionBar(); }
    SetMemberNumpadByName(n, key) { const p = this._partyGrid.GetPanelByName(n); if (p) p.SelectNumpadCell(key); }
    TriggerMemberCooldownByName(n, sec) { const p = this._partyGrid.GetPanelByName(n); if (p) p.TriggerCooldown(sec); }
    CancelMemberCooldownByName(n) { const p = this._partyGrid.GetPanelByName(n); if (p) p.CancelCooldown(); }
    RenameMemberByName(cur, newName) { if (!newName) return; const p = this._partyGrid.GetPanelByName(cur); if (!p) return; p.Data.PlayerName = newName; p.Invalidate(); }
    RemovePartyMemberByName(n) { return this._partyGrid.RemoveMemberByName(n); }
    GetOrAddMemberPanel(n) { return this._partyGrid.FindOrAddMember(n); }

    // ── Self-State API ──────────────────────────────────────────────────────
    get SelfData() { return this._selfData; }
    SetSelfName(name) {
        if (!this._selfData) return;
        if (name === null || name === undefined || String(name).trim() === '') return;
        const trimmed = String(name).trim();
        if (this._selfData.PlayerName === trimmed) return;
        this._selfData.PlayerName = trimmed;
    }
    UpdateSelfHealthStamina(h, s) { if (!this._selfData) return; this._selfData.HealthPercent = PartyMemberData.clamp01(h); this._selfData.StaminaPercent = PartyMemberData.clamp01(s); }
    UpdateSelfSustenance(w, f) { if (!this._selfData) return; this._selfData.WaterPercent = PartyMemberData.clamp01(w); this._selfData.FoodPercent = PartyMemberData.clamp01(f); }
    UpdateSelfFavor(f) { if (!this._selfData) return; this._selfData.FavorPercent = PartyMemberData.clamp01(f); }
    ShowSelfAction(label, p = 0.0) { if (!this._selfData) return; this._selfData.ActionLabel = label ? label : 'Action'; this._selfData.ActionPercent = PartyMemberData.clamp01(p); this._selfData.ActionBarVisible = true; }
    UpdateSelfAction(p) { if (!this._selfData) return; this._selfData.ActionPercent = PartyMemberData.clamp01(p); }
    HideSelfAction() { if (!this._selfData) return; this._selfData.ActionBarVisible = false; }
    TriggerSelfCooldown(sec) { if (!this._selfData) return; this._selfData.CooldownTotalMs = Math.max(0, VB.cintDouble(sec * 1000)); this._selfData.CooldownRemainingMs = this._selfData.CooldownTotalMs; this._selfData.CooldownActive = this._selfData.CooldownTotalMs > 0; }
    CancelSelfCooldown() { if (!this._selfData) return; this._selfData.CooldownActive = false; this._selfData.CooldownRemainingMs = 0; }
    SetSelfNumpad(k) { if (!this._selfData) return; this._selfData.SelectedNumpadKey = k; }
    SetSelfHighlighted(flag) { if (!this._selfData) return; this._selfData.IsInCombat = flag; }
    ResetCombatParameters() {
        this._selfData.IsInCombat = false;
        this._selfData.IsStunned = false;
        this._selfData.SelectedNumpadKey = 0;
        this._selfData.ShelterDirection = 0;
    }

    // ── UI Functionality ────────────────────────────────────────────────────
    CheckBox1_CheckedChanged() {
        if (this._selfData) {
            if (this._captureSurface) {
                this._selfData.FavorEnabled = this.c.CheckBox1.Checked;
                this._csSetFavorVisible(this.c.CheckBox1.Checked);
            }
        }
    }
    Button1_Click() {
        if (this.c.SettingsPanel.Visible === true) {
            this.c.SettingsPanel.Visible = false;
            this._csSetVisible(false);
            this.SaveAllUserSettings();
        } else {
            this.c.SettingsPanel.Visible = true;
            this._csSetVisible(true);
        }
    }
    Button2_Click() { this.c.DebugPanel.Visible = !this.c.DebugPanel.Visible; }
    SyncSelfNameFromTextBox() { try { this.SetSelfName(this.c.CharacterNameTextBox.Text); } catch (_) { /* ignore */ } }
    CharacterNameTextBox_TextChanged() { if (this._selfData) this.SetSelfName(this.c.CharacterNameTextBox.Text); }

    StartLogWatcher() {
        const CurrYear = String(this.currentdate.getFullYear());
        let CurrMonth = String(this.currentdate.getMonth() + 1);
        if (Math.trunc(Number(CurrMonth)) < 10) CurrMonth = '0' + (this.currentdate.getMonth() + 1);
        const sep = this.platform.pathSep;
        const base = this.c.GamePathTextBox.Text + 'players' + sep + this.c.CharacterNameTextBox.Text + sep + 'logs' + sep;
        this.EventLogfile = base + '_Event.' + CurrYear + '-' + CurrMonth + '.txt';
        this.CombatLogfile = base + '_Combat.' + CurrYear + '-' + CurrMonth + '.txt';
        this.LogScanTick.Start();
    }

    async LogScanTick_Tick() {
        if (this._logTickBusy) return;
        this._logTickBusy = true;
        try {
            this.EvtLogStreamer(this.EventLogfile, this.c.EventTextBox);
            this.CbtLogStreamer(this.CombatLogfile, this.c.CombatTextBox);
            await this.SampleSelfBars();
            this.SelfSubPanelDisplay.SetData(this._selfData);
            this.SelfSubPanelDisplay.AutoResizeHeight();
            this.SelfSubPanelDisplay.Invalidate();
        } catch (e) {
            this.platform.unhandledException(e);
        } finally {
            this._logTickBusy = false;
        }
    }

    RadioButton1_CheckedChanged() {
        this.c.RadioButton2.Checked = false;
        this.c.GamePathTextBox.Text = this.platform.defaultGamePaths.standalone;
    }
    RadioButton2_CheckedChanged() {
        this.c.RadioButton1.Checked = false;
        this.c.GamePathTextBox.Text = this.platform.defaultGamePaths.steam;
    }
    NumericUpDown1_ValueChanged() {
        if (this._partyGrid) this._partyGrid.Columns = VB.cintDouble(this.c.NumericUpDown1.Value);
    }

    // ── UI Network Button Handlers ──────────────────────────────────────────
    async btnHost_Click() {
        try {
            await this.CheckForUpdates(this.c.ServerAddressBox.Text);
            if (this.API_Update_Required === false) {
                this.NetworkClient = new SecureChannelClient(this.c.ServerAddressBox.Text, { fetch: this.platform.fetch });
                try {
                    this.SyncSelfNameFromTextBox();
                    const ok = await this.NetworkClient.createChannelAsync(this.c.txtPassword.Text);
                    if (ok) {
                        this.AddEvent(`[net] hosting channel as '${this._selfData.PlayerName}'`);
                        this.ClearRemoteMembers();
                        this.StartLogWatcher();
                        this.NetworkTimer.Start();
                        this.HandleNetworkButtonVisibility(true);
                    } else {
                        this.AddEvent('[net] channel already exists - use Join instead');
                    }
                } catch (ex) {
                    this.AddEvent(`[net] host failed: ${ex.message}`);
                }
            }
        } catch (e) { this.platform.unhandledException(e); }
    }

    async btnJoin_Click() {
        try {
            await this.CheckForUpdates(this.c.ServerAddressBox.Text);
            if (this.API_Update_Required === false) {
                this.NetworkClient = new SecureChannelClient(this.c.ServerAddressBox.Text, { fetch: this.platform.fetch });
                try {
                    this.SyncSelfNameFromTextBox();
                    const ok = await this.NetworkClient.joinChannelAsync(this.c.txtPassword.Text);
                    if (ok) {
                        this.AddEvent(`[net] joined channel as '${this._selfData.PlayerName}'`);
                        this.ClearRemoteMembers();
                        this.StartLogWatcher();
                        this.NetworkTimer.Start();
                        this.HandleNetworkButtonVisibility(true);
                    } else {
                        this.AddEvent('[net] join failed - wrong password or channel does not exist');
                    }
                } catch (ex) {
                    this.AddEvent(`[net] join failed: ${ex.message}`);
                }
            }
        } catch (e) { this.platform.unhandledException(e); }
    }

    btnLeave_Click() {
        this.NetworkTimer.Stop();
        const client = this.NetworkClient;
        // Detach first so an in-flight tick can neither broadcast nor re-add members.
        this.NetworkClient = new SecureChannelClient(this.c.ServerAddressBox.Text || 'https://wurmmaps.xyz/WurmShare', { fetch: this.platform.fetch });
        this.SendLeaveNotice(client);
        this.ClearRemoteMembers();
        this.AddEvent('[net] stopped listening');
        this.HandleNetworkButtonVisibility(false);
    }

    HandleNetworkButtonVisibility(state) {
        if (state === true) { this.c.btnHost.Visible = false; this.c.btnJoin.Visible = false; this.c.btnLeave.Visible = true; }
        else { this.c.btnHost.Visible = true; this.c.btnJoin.Visible = true; this.c.btnLeave.Visible = false; }
    }

    // ── Network Communication ───────────────────────────────────────────────
    async SendNetworkMessage(msg) { await this.NetworkClient.postMessageAsync(msg); }

    async NetworkTimer_Tick() {
        if (this._networkTickBusy) return;
        this._networkTickBusy = true;
        try {
            await this.ReceiveAndDispatchAsync();
            await this.BroadcastSelfAsync();
        } finally {
            this._networkTickBusy = false;
        }
    }

    /**
     * Poll the channel. Differences from the original (all additive):
     *   - a full page means a backlog is waiting: keep fetching right away instead of one page
     *     per 3 s tick, so a newcomer is current within one tick (older servers)
     *   - every message is a complete state snapshot, so only each player's NEWEST message in
     *     the batch is applied - no replaying the history frame by frame
     *   - messages already older than MEMBER_TIMEOUT_MS (by server clock) don't create members,
     *     so players who left long ago don't reappear
     *   - leave notices remove the member; silent members time out
     */
    async ReceiveAndDispatchAsync() {
        const client = this.NetworkClient;
        if (!client) return;
        if (!client.isJoined) return;
        const batch = [];
        let serverTime = null, failure = null;
        try {
            for (let page = 0; page < MAX_CATCHUP_PAGES; page++) {
                const r = await client.getMessagesDetailedAsync();
                batch.push(...r.messages);
                if (r.serverTime !== null) serverTime = r.serverTime;
                if (r.pageCount < SecureChannelClient.PAGE_SIZE) break;
            }
        } catch (ex) { failure = ex; }
        if (client !== this.NetworkClient) return;          // left / re-joined while waiting
        if (batch.length > 0) this.DispatchBatch(batch, serverTime);
        if (failure) { this.AddEvent(`[net] receive failed: ${failure.message}`); return; }
        this.ExpireSilentMembers();
    }

    DispatchBatch(batch, serverTime) {
        const now = Date.now();
        let ref = serverTime;                               // server clock: no client clock skew
        if (ref === null) for (const m of batch) if (m.createdAt !== null && (ref === null || m.createdAt > ref)) ref = m.createdAt;
        const latest = new Map();
        for (const m of batch) {
            const msg = m.text;
            if (msg === null || msg === undefined || msg === '') continue;
            const incoming = PartyMemberData.tryFromJson(msg);
            if (!incoming) { this.AddEvent(msg); continue; }    // chat / non-state text, as before
            const ageMs = (ref !== null && m.createdAt !== null) ? Math.max(0, ref - m.createdAt) : 0;
            latest.set(VB.upperInvariantSimple(String(incoming.PlayerName)), { incoming, ageMs, leaving: isLeaveNotice(msg) });
        }
        for (const { incoming, ageMs, leaving } of latest.values()) {
            if (leaving) { this.RemoveRemoteMember(incoming.PlayerName); continue; }
            if (ageMs > MEMBER_TIMEOUT_MS) continue;          // stale history: that player is gone
            try { this.ApplyIncomingMemberData(incoming, now - ageMs); }
            catch (ex) { this.AddEvent(`[net] apply failed for '${incoming.PlayerName}': ${ex.message}`); }
        }
    }

    ApplyIncomingMemberData(incoming, seenAt = Date.now()) {
        if (!incoming) return;
        if (incoming.PlayerName === null || String(incoming.PlayerName).trim() === '') return;
        if (this._selfData && VB.equalsOrdinalIgnoreCase(incoming.PlayerName, this._selfData.PlayerName)) return;
        let panel = this._partyGrid.GetPanelByName(incoming.PlayerName);
        let wasActionVisible = false, wasFavorEnabled = false, isNew = false;
        if (!panel) { panel = this._partyGrid.AddMember(incoming.PlayerName); isNew = true; }
        else { wasActionVisible = panel.Data.ActionBarVisible; wasFavorEnabled = panel.Data.FavorEnabled; }
        panel.Data.updateFrom(incoming);
        panel.lastSeen = Math.max(panel.lastSeen, seenAt);
        if (isNew || panel.Data.ActionBarVisible !== wasActionVisible || panel.Data.FavorEnabled !== wasFavorEnabled) panel.AutoResizeHeight();
        panel.Invalidate();
    }

    /** Remove one remote member's panel (never the "Self" panel). */
    RemoveRemoteMember(name) {
        const i = this._partyGrid.IndexOfName(name);
        if (i < 0 || this._partyGrid.Panels[i] === this.SelfSubPanelDisplay) return false;
        this._partyGrid.RemoveMemberAt(i);
        return true;
    }
    /** Remove every remote member (leaving, or starting a new session). */
    ClearRemoteMembers() {
        const keep = this._partyGrid.Panels.filter(p => p === this.SelfSubPanelDisplay);
        if (keep.length === this._partyGrid.Panels.length) return;
        this._partyGrid.panels = keep;
        this._partyGrid.Reflow();
    }
    /** Called after a successful poll: members silent for MEMBER_TIMEOUT_MS have left. */
    ExpireSilentMembers(now = Date.now()) {
        for (const p of this._partyGrid.Panels.slice()) {
            if (p === this.SelfSubPanelDisplay) continue;
            if (now - p.lastSeen > MEMBER_TIMEOUT_MS) this.RemoveRemoteMember(p.Data.PlayerName);
        }
    }

    /** Tell the party we are leaving (best effort; old clients just see one more state update). */
    async SendLeaveNotice(client = this.NetworkClient) {
        if (!client || !client.isJoined || !this._selfData) return;
        try {
            const json = this._selfData.toJson();
            await withTimeout(client.postMessageAsync(json.slice(0, -1) + ',"Leaving":true}'), LEAVE_NOTICE_TIMEOUT_MS);
        } catch (_) { /* the others will time us out instead */ }
    }

    async BroadcastSelfAsync() {
        if (!this._selfData) return;
        if (!this.NetworkClient || !this.NetworkClient.isJoined) return;
        let payload;
        try { payload = this._selfData.toJson(); }
        catch (ex) { this.AddEvent(`[net] serialize self failed: ${ex.message}`); return; }
        try { await this.NetworkClient.postMessageAsync(payload); }
        catch (ex) { this.AddEvent(`[net] broadcast failed: ${ex.message}`); }
    }

    // ── Form Closing / Dispose ──────────────────────────────────────────────
    CleanupPartySystem() { this._cooldownTimer.Stop(); }
    Form1_FormClosing() { this.CleanupPartySystem(); }
    Button6_Click() { this.c.QuickStartGuidePanel.Visible = !this.c.QuickStartGuidePanel.Visible; }
    async Button7_Click() {
        if (this._closing) return;
        this._closing = true;
        this.NetworkTimer.Stop();
        await this.SendLeaveNotice();
        this.Form1_FormClosing();
        this.LogScanTick.Stop();
        this.NetworkTimer.Stop();
        this.platform.exit();
    }
    UpdateNotifDismissButton_Click() { this.c.UpdateNotifPanel.Visible = false; }
    /** Close on the Settings panel = the gear toggle while open (hides capture boxes, saves settings). */
    SettingsCloseButton_Click() { if (this.c.SettingsPanel.Visible) this.Button1_Click(); }
    DebugCloseButton_Click() { this.c.DebugPanel.Visible = false; }
    QuickStartCloseButton_Click() { this.c.QuickStartGuidePanel.Visible = false; }
    CheckBox2_CheckedChanged() {
        if (!this.SelfSubPanelDisplay) return;
        this.SelfSubPanelDisplay.Visible = this.c.CheckBox2.Checked;
        this._partyGrid.Reflow();
    }

    // ── For the renderer ────────────────────────────────────────────────────
    partySnapshot() {
        return {
            columns: this._partyGrid.Columns,
            panels: this._partyGrid.Panels.map(p => ({ visible: p.Visible, data: p.Data.toPlain() })),
        };
    }
}

module.exports = { WurmShareOverlay, WinTimer, PartyGrid, SubPanel, isLeaveNotice, MEMBER_TIMEOUT_MS };
