/*
 * layouts.js - pure layout maths ported from
 *   CaptureSurfacePanel.vb  (bar boxes, size clamping, min heights)
 *   PartySubPanel.vb        (PreferredHeight)
 *   PartyGridPanel.vb       (Reflow)
 * Shared by the main process (capture geometry, model) and renderers (drawing).
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Layouts = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const vbRound = (d) => {               // Math.Round(Double) = banker's rounding
        const f = Math.floor(d), diff = d - f;
        if (diff > 0.5) return f + 1;
        if (diff < 0.5) return f;
        return f % 2 === 0 ? f : f + 1;
    };

    // ── CaptureSurfacePanel ──────────────────────────────────────────────────

    const NubSize = 10;
    const MinimumPanelWidth = 16;

    /** State object mirroring CaptureSurfacePanel's fields. */
    function newCaptureSurface() {
        return {
            x: 10, y: 10, width: 200, height: 0,
            baseHpStam: 13, baseFavor: 10, baseFoodWater: 8,
            favorVisible: true, visible: false,
        };
    }
    function basePanelHeight(cs) {
        let h = cs.baseHpStam + cs.baseFoodWater + NubSize;
        if (cs.favorVisible) h += cs.baseFavor;
        return h;
    }
    function minimumPanelHeight(cs) {
        let sumOfBases = cs.baseHpStam + cs.baseFoodWater;
        let smallestBase = Math.min(cs.baseHpStam, cs.baseFoodWater);
        if (cs.favorVisible) {
            sumOfBases += cs.baseFavor;
            smallestBase = Math.min(smallestBase, cs.baseFavor);
        }
        return Math.ceil(sumOfBases / smallestBase) + NubSize;
    }
    /** SetBoundsCore clamp - every size assignment goes through here. */
    function setSize(cs, width, height) {
        const minH = minimumPanelHeight(cs);
        if (height < minH) height = minH;
        if (width < MinimumPanelWidth) width = MinimumPanelWidth;
        cs.width = width;
        cs.height = height;
    }
    function reflowAfterBaseChange(cs) {
        const minH = minimumPanelHeight(cs);
        if (cs.height < minH) setSize(cs, cs.width, minH);
    }
    function setBase(cs, which, value) {
        if (value < 1) value = 1;
        if (cs[which] === value) return;
        cs[which] = value;
        reflowAfterBaseChange(cs);
    }
    function setFavorVisible(cs, value) {
        if (cs.favorVisible === value) return;
        cs.favorVisible = value;
        const minH = minimumPanelHeight(cs);
        if (cs.height < minH) setSize(cs, cs.width, minH);
    }
    /** ApplyLayout - pixel-exact child rectangles (relative to the panel). */
    function captureSurfaceLayout(cs) {
        const w = Math.max(0, cs.width);
        const totalH = Math.max(0, cs.height);
        const barArea = Math.max(0, totalH - NubSize);
        let baseBars = cs.baseHpStam + cs.baseFoodWater;
        if (cs.favorVisible) baseBars += cs.baseFavor;
        const scale = baseBars > 0 ? barArea / baseBars : 0.0;
        const hpStamH = vbRound(cs.baseHpStam * scale);
        const favorH = cs.favorVisible ? vbRound(cs.baseFavor * scale) : 0;
        let foodWaterH = barArea - hpStamH - favorH;
        if (foodWaterH < 0) foodWaterH = 0;
        const out = {};
        out.hpStam = { x: 0, y: 0, w, h: hpStamH };
        let y = hpStamH;
        if (cs.favorVisible) { out.favor = { x: 0, y, w, h: favorH }; y += favorH; }
        else out.favor = { x: 0, y: 0, w: 0, h: 0 };
        const half = Math.trunc(w / 2);
        out.water = { x: 0, y, w: half, h: foodWaterH };
        out.food = { x: half, y, w: w - half, h: foodWaterH };
        y += foodWaterH;
        out.nub = { x: Math.max(0, w - NubSize), y, w: NubSize, h: NubSize };
        return out;
    }

    // ── PartySubPanel ────────────────────────────────────────────────────────

    const P = {
        Padding: 6, BarHeight: 19, ThinBarHeight: 8, ActionBarHeight: 8, CooldownBarHeight: 8,
        FavorBarHeight: 10, NameHeight: 16, NumpadCellSize: 18, RowGap: 2, CornerRadius: 2,
        StanceGap: 3, ShelterBarThickness: 4, ShelterBarGap: 0,
    };
    P.StanceCellW = Math.trunc(P.NumpadCellSize / 2);

    function preferredHeight(data) {
        let h = P.Padding;
        h += P.NameHeight + P.RowGap;
        h += P.BarHeight + P.RowGap;
        if (data.FavorEnabled === true) h += P.FavorBarHeight + P.RowGap;
        h += P.ThinBarHeight + P.RowGap;
        h += P.CooldownBarHeight + P.RowGap;
        h += P.Padding;
        return h;
    }

    // ── PartyGridPanel.Reflow ────────────────────────────────────────────────

    /**
     * @param panels  [{visible, data}] in grid order
     * @param columns desired column count (>=1)
     * @param clientWidth grid ClientSize.Width
     * @returns array (same order as `panels`) of {x,y,w,h} or null for panels
     *          that keep their previous bounds (invisible ones / no-op reflow)
     */
    function reflow(panels, columns, clientWidth, padding = 6, cellSpacing = 6) {
        const visible = panels.filter(p => p.visible);
        if (visible.length === 0) return null;
        if (panels.length === 0) return null;
        const availW = clientWidth - padding * 2;
        const cols = Math.max(1, Math.min(columns, panels.length));
        const cellW = Math.trunc((availW - (cellSpacing * (cols - 1))) / cols);
        const rowHeights = [0];
        for (let i = 0; i < visible.length; i++) {
            const r = Math.trunc(i / cols);
            while (rowHeights.length <= r) rowHeights.push(0);
            rowHeights[r] = Math.max(rowHeights[r], preferredHeight(visible[i].data));
        }
        const result = new Map();
        for (let i = 0; i < visible.length; i++) {
            const col = i % cols, row = Math.trunc(i / cols);
            const x = padding + col * (cellW + cellSpacing);
            let y = padding;
            for (let r = 0; r < row; r++) y += rowHeights[r] + cellSpacing;
            result.set(visible[i], { x, y, w: cellW, h: rowHeights[row] });
        }
        return panels.map(p => result.get(p) || null);
    }

    return {
        vbRound, NubSize, MinimumPanelWidth, newCaptureSurface, basePanelHeight, minimumPanelHeight,
        setSize, setBase, setFavorVisible, captureSurfaceLayout, SubPanel: P, preferredHeight, reflow,
    };
});
