/*
 * layout-augment.js
 * ===========================================================================
 * Window behaviour added on top of the original designer layout (layout.json
 * stays a pure, regenerable copy of Form1.Designer.vb):
 *
 *   - every panel except the capture surface gets a close button (top-right)
 *     and a resize grabber (bottom-right), styled like Button7 and
 *     MasterPanelResizeGrabber
 *   - anchor rules so panel contents follow the panel when it is resized
 *   - minimum panel sizes, and which drag/resize "source" each panel uses
 * ===========================================================================
 */
'use strict';

/** Panel -> drag source id used when the panel is dragged from anywhere inside it. */
const PANEL_DRAG_SOURCE = {
    MasterPanel: 'move:MasterPanel', SettingsPanel: 'move:SettingsPanel', DebugPanel: 'move:DebugPanel',
    QuickStartGuidePanel: 'move:QuickStartGuidePanel', UpdateNotifPanel: 'move:UpdateNotifPanel',
};

/** The original drag-nub buttons - obsolete now that panels drag from anywhere, so removed. */
const REMOVED_DRAG_NUBS = ['MainButton', 'Button3', 'Button4', 'Button5', 'Button8'];

/** Resize grabber -> panel it resizes. */
const GRABBER_PANEL = {
    MasterPanelResizeGrabber: 'MasterPanel', SettingsResizeGrabber: 'SettingsPanel',
    DebugResizeGrabber: 'DebugPanel', QuickStartResizeGrabber: 'QuickStartGuidePanel',
    UpdateNotifResizeGrabber: 'UpdateNotifPanel',
};

/** Smallest size a panel can be resized to (keeps title bar, close button and grabber usable). */
const MIN_SIZE = {
    MasterPanel: { w: 150, h: 100 },
    SettingsPanel: { w: 300, h: 545 },          // narrower/shorter and the group boxes' contents collide
    DebugPanel: { w: 300, h: 200 },
    QuickStartGuidePanel: { w: 890, h: 475 },   // fixed help text: can grow, never shrink below its design size
    UpdateNotifPanel: { w: 360, h: 120 },
};

/** INI keys for the sizes of the panels that were not resizable in the original. */
const SIZE_KEYS = {
    SettingsPanel: ['PS_Settings_X', 'PS_Settings_Y'], DebugPanel: ['PS_Debug_X', 'PS_Debug_Y'],
    QuickStartGuidePanel: ['PS_QuickStart_X', 'PS_QuickStart_Y'],
};

function augmentLayout(original) {
    const L = JSON.parse(JSON.stringify(original));
    const C = L.controls;
    const closeTpl = C.Button7.props, grabTpl = C.MasterPanelResizeGrabber.props;

    // Remove the drag nubs and close the gap they leave in the master panel's title strip.
    for (const nub of REMOVED_DRAG_NUBS) {
        for (const c of Object.values(C)) c.children = c.children.filter(k => k !== nub);
        delete C[nub];
        L.creationOrder = L.creationOrder.filter(k => k !== nub);
    }
    const shift = C.Button1.props.Location.x - 2;          // gear moves to x=2 (was 27)
    for (const n of ['Button1', 'Button6', 'MasterPanelTitle']) {
        C[n].props.Location = { x: C[n].props.Location.x - shift, y: C[n].props.Location.y };
    }

    function add(name, parent, props) {
        C[name] = { name, type: 'Button', props, children: [] };
        C[parent].children.unshift(name);              // front of the z-order
        L.creationOrder.push(name);
    }
    const panels = [['SettingsPanel', 'BorderPanel2', 'Settings'], ['DebugPanel', 'BorderPanel3', 'Debug'],
        ['QuickStartGuidePanel', 'BorderPanel4', 'QuickStart'], ['UpdateNotifPanel', 'BorderPanel5', 'UpdateNotif']];
    for (const [panel, border, short] of panels) {
        const { w, h } = C[panel].props.Size;
        if (panel !== 'UpdateNotifPanel') {            // UpdateNotif already has its dismiss (close) button
            add(short + 'CloseButton', border, Object.assign({}, closeTpl, { Location: { x: w - 24, y: 0 }, Anchor: ['Top', 'Right'] }));
        }
        add(short + 'ResizeGrabber', border, Object.assign({}, grabTpl, { Location: { x: w - 25, y: h - 24 }, Anchor: ['Bottom', 'Right'] }));
    }

    const anchor = (name, a) => { C[name].props.Anchor = a; };
    const TLR = ['Top', 'Left', 'Right'];

    // Settings: group boxes and text fields stretch; spinners stay right; title/buttons stay centred.
    C.Button2.props.Location = { x: 265, y: 2 };       // bolt moves left to make room for the close button
    anchor('Button2', ['Top', 'Right']);
    for (const n of ['GroupBox2', 'GroupBox1', 'GroupBox3', 'GroupBox5', 'ServerAddressBox', 'txtPassword',
        'GamePathTextBox', 'CharacterNameTextBox']) anchor(n, TLR);
    for (const n of ['BaseHealthStaminaHeightSelector', 'BaseFavorHeightSelector', 'BaseFoodWaterHeightSelector', 'CheckBox2']) anchor(n, ['Top', 'Right']);
    for (const n of ['Label1', 'btnHost', 'btnJoin', 'btnLeave', 'RadioButton1', 'RadioButton2', 'CheckBox1']) anchor(n, ['Top']);

    // Debug: the three log boxes share the height between the header and the bottom margin.
    anchor('Label33', ['Top', 'Left']);           // designer had Bottom-only; keep it beside the title
    const dbgH = C.DebugPanel.props.Size.h;
    const top0 = C.NetCommsTextBox.props.Location.y;
    const bottom0 = dbgH - (C.CombatTextBox.props.Location.y + C.CombatTextBox.props.Size.h);
    for (const n of ['NetCommsTextBox', 'EventTextBox', 'CombatTextBox']) {
        anchor(n, ['Left', 'Right']);
        C[n].props.VScale = { top0, bottom0, span: dbgH - top0 - bottom0 };
    }

    // Quick Start: help text block stretches along the bottom; the settings explainer stays at the right.
    anchor('GroupBox4', ['Top', 'Right']);
    anchor('Label44', ['Bottom', 'Left', 'Right']);

    // Update notification: inner panel stretches; buttons keep to the bottom corners.
    anchor('UpdateNotifSubPanel', ['Top', 'Bottom', 'Left', 'Right']);
    anchor('UpdateButton1', ['Bottom', 'Left']);
    anchor('UpdateButton2', ['Bottom', 'Right']);
    return L;
}

module.exports = { augmentLayout, PANEL_DRAG_SOURCE, REMOVED_DRAG_NUBS, GRABBER_PANEL, MIN_SIZE, SIZE_KEYS };
