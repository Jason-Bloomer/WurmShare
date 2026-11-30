/*
 * app.js - the "UI thread". Builds every panel's controls from layout.json
 * (generated from Form1.Designer.vb), mirrors control state pushed by the
 * main-process form model, and forwards user input back to it.
 *
 * The master window hosts MasterPanel; the other panels are child windows
 * opened with window.open() so that they share this renderer process and
 * this JS context (their DOM is built and driven from here).
 */
(async function () {
    'use strict';
    const { css, buttonColors } = WinColors;
    const init = await window.wurm.init();
    const L = init.layout;
    const CTL = L.controls;
    const els = {};                    // control name -> element
    const docs = {};                   // panel name -> document
    const IMG_FILE = {
        border_corner_bottom_left2: 'border-corner-bottom-left2.png', border_corner_bottom_right2: 'border-corner-bottom-right2.png',
        border_corner_top_left2: 'border-corner-top-left2.png', border_corner_top_right2: 'border-corner-top-right2.png',
        border_top: 'border-top.png', border_bottom_edge: 'border-bottom.png', border_left: 'border-left.png', border_right: 'border-right.png',
        drag_nub: 'drag-nub.png', gear: 'gear.png', bolt: 'bolt.png', Close_Button: 'Close-Button.png',
        resize_nub: 'resize-nub.png', serverinfo_ui: 'serverinfo-ui.png',
    };
    const imgUrl = (k) => 'app://wurmshare/assets/img/' + IMG_FILE[k];
    const images = {};
    await Promise.all(Object.keys(IMG_FILE).map(k => new Promise((res) => {
        const im = new Image(); im.onload = () => res(); im.onerror = () => res(); im.src = imgUrl(k); images[k] = im;
    })));

    // Decimal separator of the OS locale for $"{x:0.0}" (current culture).
    let decSep = '.';
    try { decSep = new Intl.NumberFormat(init.locale).formatToParts(1.5).find(p => p.type === 'decimal').value; } catch (_) { /* keep '.' */ }
    const fmt = { p0: (v) => VB.formatP0(v), f1: (v) => VB.format0_0(v, decSep) };

    const SYSTEM = { ControlText: [0, 0, 0], ControlDark: [160, 160, 160], ControlDarkDark: [105, 105, 105], ControlLightLight: [255, 255, 255] };
    const color = (c) => (typeof c === 'string' && c.startsWith('system:')) ? SYSTEM[c.slice(7)] : c;
    const isTransparent = (c) => c && c.length === 4 && c[3] === 0;
    const fontCss = (f) => {
        const px = Math.round(f.size * 96 / 72);          // GDI font height rounding
        const fam = f.family === 'Microsoft Sans Serif' ? 'var(--mss)' : `"${f.family}", var(--mss)`;
        return `${f.bold ? 'bold ' : ''}${px}px ${fam}`;
    };
    const CURSOR = { SizeAll: 'move', No: 'not-allowed', SizeNWSE: 'nwse-resize', Default: 'default' };

    // ── Build ────────────────────────────────────────────────────────────────

    /** Compute CSS geometry for a control inside its parent (Dock + Anchor). */
    function geometry(name, parentName, dockRect) {
        const p = CTL[name].props;
        const loc = p.Location || { x: 0, y: 0 }, size = p.Size || { w: 0, h: 0 };
        const st = {};
        if (dockRect && dockRect[name]) {
            const r = dockRect[name];
            Object.assign(st, r);
            return st;
        }
        const anchors = p.Anchor || ['Top', 'Left'];
        const parentSize = parentName ? clientSizeOf(parentName) : null;
        const hasL = anchors.includes('Left'), hasR = anchors.includes('Right');
        const hasT = anchors.includes('Top'), hasB = anchors.includes('Bottom');
        // Horizontal: Left / Right / both (stretch) / neither (keeps its relative centre, as WinForms does)
        if (hasR && !hasL && parentSize) st.right = (parentSize.w - loc.x - size.w) + 'px';
        else if (!hasL && !hasR && parentSize) st.left = `calc(50% - ${parentSize.w / 2 - loc.x}px)`;
        else st.left = loc.x + 'px';
        if (hasL && hasR && parentSize) st.right = (parentSize.w - loc.x - size.w) + 'px';
        if (!(hasL && hasR)) st.width = size.w + 'px';
        // Vertical
        if (p.VScale) {
            // share the height between a fixed header (top0) and a fixed bottom margin (bottom0)
            const { top0, bottom0, span } = p.VScale, fixed = top0 + bottom0;
            st.top = `calc(${top0}px + ${(loc.y - top0) / span} * (100% - ${fixed}px))`;
            st.height = `calc(${size.h / span} * (100% - ${fixed}px))`;
            return st;
        }
        if (hasB && !hasT && parentSize) st.bottom = (parentSize.h - loc.y - size.h) + 'px';
        else if (!hasT && !hasB && parentSize) st.top = `calc(50% - ${parentSize.h / 2 - loc.y}px)`;
        else st.top = loc.y + 'px';
        if (hasT && hasB && parentSize) st.bottom = (parentSize.h - loc.y - size.h) + 'px';
        else st.height = size.h + 'px';
        return st;
    }
    function clientSizeOf(name) {
        const p = CTL[name].props;
        if (p.Size) {
            const b = p.BorderStyle === 'FixedSingle' ? 2 : 0;
            return { w: p.Size.w - b, h: p.Size.h - b };
        }
        return { w: 0, h: 0 };
    }
    /** WinForms docking: children are docked from the back of the z-order (last added) forwards. */
    function dockLayout(name) {
        const kids = CTL[name].children;
        const out = {};
        let top = 0;
        for (let i = kids.length - 1; i >= 0; i--) {
            const k = CTL[kids[i]]; const d = k.props.Dock;
            if (d === 'Top') { out[kids[i]] = { left: '0px', right: '0px', top: top + 'px', height: k.props.Size.h + 'px' }; top += k.props.Size.h; }
        }
        for (let i = kids.length - 1; i >= 0; i--) {
            if (CTL[kids[i]].props.Dock === 'Fill') out[kids[i]] = { left: '0px', right: '0px', top: top + 'px', bottom: '0px' };
        }
        return out;
    }

    function build(doc, name, parentEl, amb, parentName, isRoot) {
        const c = CTL[name], p = c.props;
        const font = p.Font || amb.font;
        const fore = color(p.ForeColor) || amb.fore;
        const ownBack = p.BackColor ? color(p.BackColor) : null;
        const back = ownBack || amb.back;
        let el;
        const dockRect = parentName ? dockLayout(parentName) : null;

        switch (c.type) {
            case 'Panel': case 'BorderPanel': case 'GroupBox':
                el = doc.createElement('div');
                el.className = 'wf wf-' + c.type.toLowerCase();
                break;
            case 'Label':
                el = doc.createElement('div');
                el.className = 'wf wf-label' + (p.AutoSize ? '' : ' wrap');
                break;
            case 'Button':
                el = doc.createElement('button');
                el.className = 'wf wf-button';
                el.tabIndex = -1;
                break;
            case 'TextBox':
                el = doc.createElement('input');
                el.type = 'text'; el.className = 'wf wf-textbox'; el.spellcheck = false;
                break;
            case 'CheckBox': case 'RadioButton':
                el = doc.createElement('div');
                el.className = 'wf ' + (c.type === 'CheckBox' ? 'wf-check' : 'wf-radio');
                break;
            case 'NumericUpDown':
                el = doc.createElement('div'); el.className = 'wf wf-nud';
                break;
            case 'RichTextBox':
                el = doc.createElement('div'); el.className = 'wf wf-rtb';
                el.contentEditable = 'plaintext-only'; el.spellcheck = false;
                break;
            default:
                return null;
        }
        el.dataset.name = name;
        els[name] = el;

        // Geometry
        if (isRoot) Object.assign(el.style, { left: '0px', top: '0px', right: '0px', bottom: '0px' });
        else Object.assign(el.style, geometry(name, parentName, dockRect));
        if (p.Visible === false && !isRoot) el.classList.add('wf-hidden');   // panel visibility = window visibility
        el.style.font = fontCss(font);
        el.style.color = css(fore);
        if (p.Cursor && CURSOR[p.Cursor]) el.style.cursor = CURSOR[p.Cursor];
        // Ambient BackColor: controls paint their (inherited) BackColor opaquely unless Transparent.
        const paintBack = (c.type === 'TextBox' || c.type === 'RichTextBox' || c.type === 'NumericUpDown') ? ownBack : back;
        if (c.type !== 'Button') el.style.backgroundColor = paintBack && !isTransparent(paintBack) ? css(paintBack) : 'transparent';
        if (p.BorderStyle === 'FixedSingle' && (c.type === 'Panel')) el.style.border = '1px solid rgb(100,100,100)';

        // Type specifics
        if (c.type === 'Label') {
            el.textContent = p.Text || '';
            if (!p.AutoSize) {
                const ta = p.TextAlign || 'TopLeft';
                el.style.alignItems = /^Middle/.test(ta) ? 'center' : /^Bottom/.test(ta) ? 'flex-end' : 'flex-start';
                el.style.justifyContent = /Center$/.test(ta) ? 'center' : /Right$/.test(ta) ? 'flex-end' : 'flex-start';
                el.style.textAlign = /Center$/.test(ta) ? 'center' : /Right$/.test(ta) ? 'right' : 'left';
            } else {
                el.style.lineHeight = (p.Size ? p.Size.h : 13) + 'px';
                el.style.height = '';
            }
        } else if (c.type === 'GroupBox') {
            // Font.Height for MS Sans Serif = ceil(em * 1.2071): 8pt -> 13, 10pt -> 17, 12pt -> 20
            const textH = Math.ceil(font.size * 96 / 72 * 1.2071);
            const frame = doc.createElement('div'); frame.className = 'gb-frame';
            frame.style.top = Math.trunc(textH / 2) + 'px';
            const cap = doc.createElement('div'); cap.className = 'gb-caption';
            cap.textContent = p.Text || '';
            cap.style.lineHeight = textH + 'px';
            cap.style.backgroundColor = back && !isTransparent(back) ? css(back) : 'transparent';
            el.append(frame, cap);
        } else if (c.type === 'Button') {
            buildButton(el, name, p, back, fore);
        } else if (c.type === 'TextBox') {
            el.value = p.Text || '';
            el.style.backgroundColor = css(ownBack || [255, 255, 255]);
            el.addEventListener('input', () => send({ type: 'text', name, value: el.value }));
        } else if (c.type === 'CheckBox' || c.type === 'RadioButton') {
            const g = doc.createElement('div'); g.className = 'glyph';
            if (c.type === 'CheckBox') g.innerHTML = '<svg viewBox="0 0 9 9"><path d="M1 4.6L3.4 7L8 1.6" fill="none" stroke="#333" stroke-width="1.4"/></svg>';
            else g.innerHTML = '<div class="dot"></div>';
            const t = doc.createElement('div'); t.className = 'txt'; t.textContent = p.Text || '';
            el.append(g, t);
            if (p.Checked) el.classList.add('checked');
            const h = p.Size ? p.Size.h : 17;
            g.style.top = Math.trunc((h - 13) / 2) + 'px';
            t.style.lineHeight = h + 'px';
            el.style.height = h + 'px';
            el.tabIndex = 0;
            el.addEventListener('click', (e) => { if (e.button === 0) send({ type: 'check', name }); });
            el.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); send({ type: 'check', name }); } });
        } else if (c.type === 'NumericUpDown') {
            buildNud(doc, el, name, p);
        } else if (c.type === 'RichTextBox') {
            el.style.lineHeight = '13px';
            el.addEventListener('input', () => send({ type: 'rtb-edit', name, value: el.innerText.replace(/\n/g, '\r\n') }));
        } else if (c.type === 'BorderPanel') {
            const cv = doc.createElement('canvas'); cv.className = 'wf-paint';
            el.appendChild(cv);
            el._paint = () => {
                const w = el.clientWidth, h = el.clientHeight;
                if (!w || !h) return;
                Painters.paintBorderPanel(cv, w, h, back, {
                    CornerTL: images[p.CornerTL], CornerTR: images[p.CornerTR], CornerBL: images[p.CornerBL], CornerBR: images[p.CornerBR],
                    EdgeTop: images[p.EdgeTop], EdgeBottom: images[p.EdgeBottom], EdgeLeft: images[p.EdgeLeft], EdgeRight: images[p.EdgeRight],
                });
            };
            new doc.defaultView.ResizeObserver(() => el._paint()).observe(el);
        }

        if (isRoot && init.dragSource[name]) bindPanelDrag(el, init.dragSource[name]);
        parentEl.appendChild(el);
        // Children: Controls.Add order = front-to-back; later DOM siblings paint on top -> reverse.
        const childAmb = { font, fore, back };
        const kids = c.children.slice().reverse();
        for (const k of kids) build(doc, k, el, childAmb, name, false);
        return el;
    }

    function buildButton(el, name, p, back, fore) {
        const face = p.BackColor ? color(p.BackColor) : back;
        const flat = p.FlatStyle === 'Flat', popup = p.FlatStyle === 'Popup';
        el.classList.add(flat ? 'flat' : popup ? 'popup' : 'std');
        const faceRgb = face.slice(0, 3);
        const bc = buttonColors(faceRgb, fore);
        const faceCss = isTransparent(face) ? 'transparent' : css(face);
        el.style.setProperty('--face', faceCss);
        el.style.setProperty('--frame', css(fore));
        el.style.setProperty('--over', css(bc.lowButtonFace));
        el.style.setProperty('--down', css(bc.lowHighlight));
        el.style.setProperty('--shadow', css(bc.buttonShadow));
        el.style.setProperty('--hl', css(bc.highlight));
        if (p.BackgroundImage) {
            el.style.backgroundImage = `url("${imgUrl(p.BackgroundImage)}")`;
            const lay = p.BackgroundImageLayout || 'Tile';
            if (lay === 'Center') { el.style.backgroundPosition = 'center'; el.style.backgroundRepeat = 'no-repeat'; }
            else if (lay === 'Stretch') { el.style.backgroundSize = '100% 100%'; el.style.backgroundRepeat = 'no-repeat'; }
            else if (lay === 'Zoom') { el.style.backgroundSize = 'contain'; el.style.backgroundPosition = 'center'; el.style.backgroundRepeat = 'no-repeat'; }
            else { el.style.backgroundPosition = '0 0'; el.style.backgroundRepeat = 'repeat'; }
            el.style.backgroundOrigin = 'border-box';
            el.style.setProperty('--downpos', el.style.backgroundPosition || '0 0');
        }
        const span = el.ownerDocument.createElement('span');
        span.textContent = p.Text || '';
        el.appendChild(span);
        el._setText = (t) => { span.textContent = t; };
        const DRAG = ['MasterPanelResizeGrabber', 'SettingsResizeGrabber', 'DebugResizeGrabber', 'QuickStartResizeGrabber', 'UpdateNotifResizeGrabber'];
        if (DRAG.includes(name)) bindDrag(el, name);
        el.addEventListener('click', (e) => { if (e.button === 0) send({ type: 'click', name }); });
        el.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    function bindDrag(el, source) {
        el.addEventListener('pointerdown', (e) => {
            el.setPointerCapture(e.pointerId);
            send({ type: 'drag-start', source, button: e.button });
        });
        const end = () => send({ type: 'drag-end' });
        el.addEventListener('pointerup', end);
        el.addEventListener('lostpointercapture', end);
    }

    /**
     * Drag a panel by pressing anywhere inside it that is not a control: labels, group boxes,
     * borders, the title strip and party member panels all move the panel (via its drag nub's handler).
     */
    const INTERACTIVE = 'button, input, textarea, .wf-check, .wf-radio, .wf-nud, .wf-rtb';
    function bindPanelDrag(root, source) {
        root.addEventListener('pointerdown', (e) => {
            const t = e.target;
            if (t.closest && t.closest(INTERACTIVE)) return;
            // clicks on a scrollbar of a scrolling area are not drags
            if (t.clientWidth && (e.offsetX >= t.clientWidth || e.offsetY >= t.clientHeight) &&
                (t.scrollHeight > t.clientHeight || t.scrollWidth > t.clientWidth)) return;
            root.setPointerCapture(e.pointerId);
            root._dragging = true;
            send({ type: 'drag-start', source, button: e.button });
        });
        const end = () => { if (root._dragging) { root._dragging = false; send({ type: 'drag-end' }); } };
        root.addEventListener('pointerup', end);
        root.addEventListener('lostpointercapture', end);
    }

    function buildNud(doc, el, name, p) {
        el.style.backgroundColor = css(color(p.BackColor) || [255, 255, 255]);
        const input = doc.createElement('input'); input.type = 'text'; input.spellcheck = false;
        input.value = VB.formatDecimalF0(p.Value || 0);
        const spin = doc.createElement('div'); spin.className = 'spin';
        spin.innerHTML = '<div data-op="nud-up"><svg viewBox="0 0 7 4"><path d="M0 4L3.5 0L7 4z"/></svg></div>' +
            '<div data-op="nud-down"><svg viewBox="0 0 7 4"><path d="M0 0L3.5 4L7 0z"/></svg></div>';
        el.append(input, spin);
        let dirty = false, repeat = null;
        input.addEventListener('input', () => { dirty = true; });
        const commit = () => { if (dirty) { dirty = false; send({ type: 'nud-commit', name, value: input.value }); } };
        input.addEventListener('blur', commit);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { commit(); e.preventDefault(); }
            else if (e.key === 'ArrowUp') { commit(); send({ type: 'nud-up', name }); e.preventDefault(); }
            else if (e.key === 'ArrowDown') { commit(); send({ type: 'nud-down', name }); e.preventDefault(); }
        });
        el.addEventListener('wheel', (e) => {
            if (doc.activeElement !== input) return;
            e.preventDefault(); commit();
            const steps = Math.max(1, Math.round(Math.abs(e.deltaY) / 100)) * 3;   // MouseWheelScrollLines = 3
            for (let i = 0; i < steps; i++) send({ type: e.deltaY < 0 ? 'nud-up' : 'nud-down', name });
        }, { passive: false });
        spin.querySelectorAll('[data-op]').forEach((b) => {
            b.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                e.preventDefault(); input.focus(); commit();
                b.setPointerCapture(e.pointerId);
                const op = b.dataset.op;
                send({ type: op, name });
                let delay = 500;
                const again = () => { send({ type: op, name }); delay = Math.max(50, delay * 0.7); repeat = setTimeout(again, delay); };
                repeat = setTimeout(again, delay);
            });
            const stop = () => { clearTimeout(repeat); repeat = null; };
            b.addEventListener('pointerup', stop);
            b.addEventListener('lostpointercapture', stop);
        });
        el._input = input;
    }

    // ── Panel windows ────────────────────────────────────────────────────────

    const FORM_AMB = { font: CTL.WurmShare_Overlay.props.Font, fore: [0, 0, 0], back: CTL.WurmShare_Overlay.props.BackColor };

    /** Open a panel window (same origin -> same renderer process) and wait until its page is ready. */
    function openChild(name) {
        return new Promise((resolve, reject) => {
            const w = window.open('panel.html', name, 'popup=yes');
            if (!w) return reject(new Error('window.open failed for ' + name));
            const t0 = Date.now();
            const check = () => {
                try {
                    const d = w.document;
                    if (d && d.readyState === 'complete' && d.body && d.body.dataset.ready === '1') {
                        d.addEventListener('contextmenu', (e) => e.preventDefault());
                        d.addEventListener('dragstart', (e) => e.preventDefault());
                        docs[name] = d;
                        return resolve(w);
                    }
                } catch (_) { /* not yet accessible */ }
                if (Date.now() - t0 > 15000) return reject(new Error('timeout opening ' + name));
                setTimeout(check, 10);
            };
            check();
        });
    }

    // MasterPanel lives in this document.
    docs.MasterPanel = document;
    document.addEventListener('contextmenu', (e) => e.preventDefault());
    build(document, 'MasterPanel', document.body, FORM_AMB, null, true);

    // Party grid (created in code: PartyGridPanel docked Fill in pnlPartyHost, behind the resize grabber)
    const grid = document.createElement('div');
    grid.className = 'party-grid';
    els.pnlPartyHost.insertBefore(grid, els.pnlPartyHost.firstChild);
    const extent = document.createElement('div'); extent.className = 'scroll-extent';
    grid.appendChild(extent);

    for (const n of ['SettingsPanel', 'DebugPanel', 'QuickStartGuidePanel', 'UpdateNotifPanel']) {
        const w = await openChild(n);
        build(w.document, n, w.document.body, FORM_AMB, null, true);
    }
    const csWin = await openChild('CaptureSurface');
    const csDoc = csWin.document;
    const csRoot = csDoc.createElement('div');
    Object.assign(csRoot.style, { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, background: '#000' });
    csDoc.body.appendChild(csRoot);
    const CS_COLORS = { hpStam: 'rgb(139,0,0)', favor: 'rgb(128,0,128)', food: 'rgb(139,69,19)', water: 'rgb(0,0,139)' };
    const csEls = {};
    for (const k of ['hpStam', 'favor', 'food', 'water']) {
        const b = csDoc.createElement('div'); b.className = 'cs-box'; b.style.background = CS_COLORS[k];
        b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); send({ type: 'drag-start', source: 'cs:box', button: e.button }); });
        b.addEventListener('pointerup', () => send({ type: 'drag-end' }));
        b.addEventListener('lostpointercapture', () => send({ type: 'drag-end' }));
        csRoot.appendChild(b); csEls[k] = b;
    }
    const nub = csDoc.createElement('div'); nub.className = 'cs-nub';
    nub.addEventListener('pointerdown', (e) => { nub.setPointerCapture(e.pointerId); send({ type: 'drag-start', source: 'cs:nub', button: e.button }); });
    nub.addEventListener('pointerup', () => send({ type: 'drag-end' }));
    nub.addEventListener('lostpointercapture', () => send({ type: 'drag-end' }));
    csRoot.appendChild(nub); csEls.nub = nub;

    function renderCaptureSurface(cs) {
        const lay = Layouts.captureSurfaceLayout(cs);
        for (const k of ['hpStam', 'favor', 'food', 'water', 'nub']) {
            const r = lay[k], e = csEls[k];
            Object.assign(e.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
            e.style.display = (k === 'favor' && !cs.favorVisible) ? 'none' : '';
        }
    }

    // ── Party grid rendering (PartyGridPanel.Reflow + PartySubPanel.OnPaint) ──
    let party = init.party;
    const canvases = [];
    let fontsReady = false;
    function renderParty() {
        const bounds = Layouts.reflow(party.panels, party.columns, grid.clientWidth);
        let maxBottom = 0, maxRight = 0;
        party.panels.forEach((p, i) => {
            let cv = canvases[i];
            if (!cv) { cv = document.createElement('canvas'); canvases[i] = cv; grid.appendChild(cv); }
            const b = bounds ? bounds[i] : null;
            if (b) cv._bounds = b;
            const bb = cv._bounds;
            if (!p.visible || !bb) { cv.style.display = 'none'; return; }
            cv.style.display = '';
            cv.style.left = bb.x + 'px'; cv.style.top = bb.y + 'px';
            if (bb.w > 0 && bb.h > 0) Painters.paintPartySubPanel(cv, bb.w, bb.h, p.data, fmt);
            maxBottom = Math.max(maxBottom, bb.y + bb.h); maxRight = Math.max(maxRight, bb.x + bb.w);
        });
        for (let i = party.panels.length; i < canvases.length; i++) canvases[i].style.display = 'none';
        // AutoScroll extent includes the panel's Padding (6)
        extent.style.left = (maxRight + 5) + 'px'; extent.style.top = (maxBottom + 5) + 'px';
    }
    new ResizeObserver(() => renderParty()).observe(grid);
    document.fonts.load('bold 11px "Segoe UI", Selawik').then(() => document.fonts.load('9px "Segoe UI", Selawik')).then(() => { fontsReady = true; renderParty(); });

    // ── State from the form model ────────────────────────────────────────────

    function applyCtl(name, prop, value) {
        const el = els[name];
        if (!el) return;
        const type = CTL[name].type;
        switch (prop) {
            case 'Visible':
                if (['MasterPanel', 'SettingsPanel', 'DebugPanel', 'QuickStartGuidePanel', 'UpdateNotifPanel'].includes(name)) return; // window-level
                el.classList.toggle('wf-hidden', !value);
                break;
            case 'Text':
                if (type === 'TextBox') { if (el.value !== value) el.value = value; }
                else if (type === 'NumericUpDown') { if (el._input.value !== value) el._input.value = value; }
                else if (type === 'Button') el._setText(value);
                else if (type === 'Label') el.textContent = value;
                break;
            case 'Checked':
                el.classList.toggle('checked', !!value);
                break;
            case 'BackColor':
                if (value) el.style.backgroundColor = css(value);
                break;
            case 'Runs': {
                el.textContent = '';
                for (const r of value.runs) appendRun(el, r.text, r.color);
                if (value.scroll === 'top') el.scrollTop = 0; else el.scrollTop = el.scrollHeight;
                break;
            }
            case 'Append':
                appendRun(el, value.text, value.color);
                break;
            case 'Scroll':
                el.scrollTop = el.scrollHeight;
                break;
        }
    }
    function appendRun(el, text, col) {
        const s = el.ownerDocument.createElement('span');
        s.textContent = text.replace(/\r\n?/g, '\n');
        if (col) s.style.color = css(col);
        el.appendChild(s);
    }

    // Initial state
    for (const [name, s] of Object.entries(init.snapshot)) {
        for (const [prop, v] of Object.entries(s)) applyCtl(name, prop, v);
    }
    renderCaptureSurface(init.cs);

    window.wurm.on('ctl', ({ name, prop, value }) => applyCtl(name, prop, value));
    window.wurm.on('cs', (cs) => renderCaptureSurface(cs));
    window.wurm.on('party', (snap) => { party = snap; renderParty(); });

    function send(ev) { window.wurm.ui(ev); }
    window.__wurmshare = { els, docs, renderParty, get party() { return party; } };   // for diagnostics/tests
})();
