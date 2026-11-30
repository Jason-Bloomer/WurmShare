/*
 * winforms-colors.js - System.Windows.Forms.ControlPaint colour maths (HLSColor)
 * and ButtonBaseAdapter.ColorOptions, so Flat/Popup buttons get the same
 * border / hover / pressed colours WinForms derives from their BackColor.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.WinColors = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';
    const HLSMax = 240, RGBMax = 255, ShadowAdj = -333, HilightAdj = 500;

    function toHLS([r, g, b]) {
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const sum = max + min;
        const lum = Math.trunc(((sum * HLSMax) + RGBMax) / (2 * RGBMax));
        const dif = max - min;
        let sat, hue;
        if (dif === 0) { sat = 0; hue = 160; }
        else {
            if (lum <= HLSMax / 2) sat = Math.trunc(((dif * HLSMax) + Math.trunc(sum / 2)) / sum);
            else sat = Math.trunc(((dif * HLSMax) + Math.trunc((2 * RGBMax - sum) / 2)) / (2 * RGBMax - sum));
            const Rd = Math.trunc((((max - r) * Math.trunc(HLSMax / 6)) + Math.trunc(dif / 2)) / dif);
            const Gd = Math.trunc((((max - g) * Math.trunc(HLSMax / 6)) + Math.trunc(dif / 2)) / dif);
            const Bd = Math.trunc((((max - b) * Math.trunc(HLSMax / 6)) + Math.trunc(dif / 2)) / dif);
            if (r === max) hue = Bd - Gd;
            else if (g === max) hue = Math.trunc(HLSMax / 3) + Rd - Bd;
            else hue = Math.trunc((2 * HLSMax) / 3) + Gd - Rd;
            if (hue < 0) hue += HLSMax;
            if (hue > HLSMax) hue -= HLSMax;
        }
        return { hue, lum, sat };
    }
    function hueToRGB(n1, n2, hue) {
        if (hue < 0) hue += HLSMax;
        if (hue > HLSMax) hue -= HLSMax;
        if (hue < HLSMax / 6) return n1 + Math.trunc(((n2 - n1) * hue + Math.trunc(HLSMax / 12)) / Math.trunc(HLSMax / 6));
        if (hue < HLSMax / 2) return n2;
        if (hue < (HLSMax * 2) / 3) return n1 + Math.trunc(((n2 - n1) * (Math.trunc((HLSMax * 2) / 3) - hue) + Math.trunc(HLSMax / 12)) / Math.trunc(HLSMax / 6));
        return n1;
    }
    function fromHLS(hue, lum, sat) {
        let r, g, b;
        if (sat === 0) { r = g = b = Math.trunc((lum * RGBMax) / HLSMax); }
        else {
            let magic2;
            if (lum <= HLSMax / 2) magic2 = Math.trunc((lum * (HLSMax + sat) + Math.trunc(HLSMax / 2)) / HLSMax);
            else magic2 = lum + sat - Math.trunc(((lum * sat) + Math.trunc(HLSMax / 2)) / HLSMax);
            const magic1 = 2 * lum - magic2;
            const c = (v) => Math.trunc((v * RGBMax + Math.trunc(HLSMax / 2)) / HLSMax) & 255;
            r = c(hueToRGB(magic1, magic2, hue + Math.trunc(HLSMax / 3)));
            g = c(hueToRGB(magic1, magic2, hue));
            b = c(hueToRGB(magic1, magic2, hue - Math.trunc(HLSMax / 3)));
        }
        return [r, g, b];
    }
    function newLuma(lum, n, scale) {
        if (n === 0) return lum;
        if (scale) {
            if (n > 0) return Math.trunc((lum * (1000 - n) + (HLSMax + 1) * n) / 1000);
            return Math.trunc((lum * (n + 1000)) / 1000);
        }
        let newLum = lum + Math.trunc((n * HLSMax) / 1000);
        return Math.max(0, Math.min(HLSMax, newLum));
    }
    function darker(c, perc) {
        const h = toHLS(c);
        const zeroLum = newLuma(h.lum, ShadowAdj, true);
        return fromHLS(h.hue, zeroLum - Math.trunc(zeroLum * perc), h.sat);
    }
    function lighter(c, perc) {
        const h = toHLS(c);
        const oneLum = newLuma(h.lum, HilightAdj, true);
        return fromHLS(h.hue, h.lum + Math.trunc((oneLum - h.lum) * perc), h.sat);
    }
    const Dark = (c) => darker(c, 0.5);
    const DarkDark = (c) => darker(c, 1.0);
    const Light = (c) => lighter(c, 0.5);
    const LightLight = (c) => lighter(c, 1.0);
    const brightness = ([r, g, b]) => (Math.max(r, g, b) + Math.min(r, g, b)) / 2 / 255;
    const adjust255 = (f, v) => Math.min(255, Math.trunc(f * v));

    /** ButtonBaseAdapter.ColorOptions.Calculate() for a non-system BackColor. */
    function buttonColors(back, fore) {
        const face = back.slice(0, 3);
        const buttonShadow = Dark(face), buttonShadowDark = DarkDark(face), highlight = LightLight(face);
        let lowlight = 0.1, adjust = 1 - lowlight;
        if (brightness(face) < 0.5) { lowlight = 0.5; adjust = 1 + lowlight * 2; }
        const lowButtonFace = face.map(v => adjust255(adjust, v));
        const lowHighlight = highlight.map(v => adjust255(adjust, v));
        return { face, buttonShadow, buttonShadowDark, highlight, lowButtonFace, lowHighlight, windowFrame: fore };
    }

    const css = (c) => c.length === 4 ? `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})` : `rgb(${c[0]},${c[1]},${c[2]})`;

    return { toHLS, fromHLS, Dark, DarkDark, Light, LightLight, buttonColors, css };
});
