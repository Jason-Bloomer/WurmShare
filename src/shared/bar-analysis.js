/*
 * bar-analysis.js - port of ScreenCaptureHelper.vb (analysis half)
 *
 * Bitmaps are { width, height, data } with data = RGBA bytes, row-major,
 * stride = width*4. The .NET code read B,G,R from 32bpp ARGB memory; here we
 * read R,G,B directly - the per-pixel maths is identical.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.BarAnalysis = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function sampleRowsFor(h, sampleRows) {
        const n = Math.max(1, sampleRows);
        const rows = new Array(n);
        const mid = Math.trunc(h / 2);
        for (let i = 0; i < n; i++) {
            let rowY = mid + (i - Math.trunc((n - 1) / 2));
            if (rowY < 0) rowY = 0;
            if (rowY >= h) rowY = h - 1;
            rows[i] = rowY;
        }
        return rows;
    }

    /** ScreenCaptureHelper.AnalyseBarFill - channel-spread fill detector. */
    function analyseBarFill(bmp, channelSpread = 50, sampleRows = 3, noiseTolerance = 3, absoluteFloor = 0) {
        if (!bmp || bmp.width === 0 || bmp.height === 0) return 0.0;
        const w = bmp.width, h = bmp.height, px = bmp.data, stride = w * 4;
        const rows = sampleRowsFor(h, sampleRows);
        const majority = Math.trunc(rows.length / 2) + 1;
        const filledCol = new Uint8Array(w);
        for (let x = 0; x < w; x++) {
            let votes = 0;
            for (const rowY of rows) {
                const off = rowY * stride + x * 4;
                const r = px[off], g = px[off + 1], b = px[off + 2];
                const mx = Math.max(r, Math.max(g, b));
                const mn = Math.min(r, Math.min(g, b));
                if ((mx - mn) >= channelSpread && mx >= absoluteFloor) votes++;
            }
            filledCol[x] = votes >= majority ? 1 : 0;
        }
        let fillExtent = 0, emptyStreak = 0;
        for (let x = 0; x < w; x++) {
            if (filledCol[x]) { fillExtent = x + 1; emptyStreak = 0; }
            else {
                emptyStreak++;
                if (emptyStreak > noiseTolerance && fillExtent > 0) break;
            }
        }
        return fillExtent / w;
    }

    /** ScreenCaptureHelper.AnalyseHpStamBar - green-from-left / red-from-right compound bar. */
    function analyseHpStamBar(bmp, channelSpread = 50, sampleRows = 3, noiseTolerance = 3, absoluteFloor = 0) {
        const result = { Stamina: 0.0, Health: 1.0 };
        if (!bmp || bmp.width === 0 || bmp.height === 0) return result;
        const w = bmp.width, h = bmp.height, px = bmp.data, stride = w * 4;
        const rows = sampleRowsFor(h, sampleRows);
        const majority = Math.trunc(rows.length / 2) + 1;
        const NEITHER = 0, GREEN = 1, RED = 2;
        const cls = new Uint8Array(w);
        for (let x = 0; x < w; x++) {
            let greenVotes = 0, redVotes = 0;
            for (const rowY of rows) {
                const off = rowY * stride + x * 4;
                const r = px[off], g = px[off + 1], b = px[off + 2];
                const mx = Math.max(r, Math.max(g, b));
                const mn = Math.min(r, Math.min(g, b));
                if ((mx - mn) >= channelSpread && mx >= absoluteFloor) {
                    if (g > r && g > b) greenVotes++;
                    else if (r > g && r > b) redVotes++;
                }
            }
            if (greenVotes >= majority) cls[x] = GREEN;
            else if (redVotes >= majority) cls[x] = RED;
            else cls[x] = NEITHER;
        }
        let greenExtent = 0, nonGreenStreak = 0;
        for (let x = 0; x < w; x++) {
            if (cls[x] === GREEN) { greenExtent = x + 1; nonGreenStreak = 0; }
            else {
                nonGreenStreak++;
                if (nonGreenStreak > noiseTolerance && greenExtent > 0) break;
            }
        }
        let redExtent = 0, nonRedStreak = 0;
        for (let x = w - 1; x >= 0; x--) {
            if (cls[x] === RED) { redExtent = w - x; nonRedStreak = 0; }
            else {
                nonRedStreak++;
                if (nonRedStreak > noiseTolerance && redExtent > 0) break;
            }
        }
        result.Stamina = greenExtent / w;
        result.Health = 1.0 - (redExtent / w);
        return result;
    }

    // ── Remaining ScreenCaptureHelper analysers (ported for completeness) ────

    function colourMatches(r, g, b, c, tol) {
        return Math.abs(r - c[0]) <= tol && Math.abs(g - c[1]) <= tol && Math.abs(b - c[2]) <= tol;
    }
    function rowOf(bmp, scanRow) {
        let row = scanRow < 0 ? Math.trunc(bmp.height / 2) : scanRow;
        return Math.max(0, Math.min(row, bmp.height - 1));
    }
    function analyseBarFillByColour(bmp, filledColour, colourTolerance = 30, scanRow = -1) {
        if (!bmp || bmp.width === 0 || bmp.height === 0) return 0.0;
        const row = rowOf(bmp, scanRow);
        let last = -1;
        for (let x = 0; x < bmp.width; x++) {
            const o = (row * bmp.width + x) * 4;
            if (colourMatches(bmp.data[o], bmp.data[o + 1], bmp.data[o + 2], filledColour, colourTolerance)) last = x;
        }
        return last < 0 ? 0.0 : (last + 1) / bmp.width;
    }
    const analyseBarFillFast = analyseBarFillByColour;
    function analyseBarFillMultiRow(bmp, filledColour, colourTolerance = 30, sampleRows = 5) {
        if (!bmp || bmp.height < 1) return 0.0;
        const results = [];
        const step = bmp.height <= 1 ? 0 : (bmp.height - 1) / Math.max(1, sampleRows - 1);
        for (let i = 0; i < sampleRows; i++) {
            const rowY = Math.min(roundHalfEven(i * step), bmp.height - 1);
            results.push(analyseBarFillByColour(bmp, filledColour, colourTolerance, rowY));
        }
        results.sort((a, b) => a - b);
        return results[Math.trunc(results.length / 2)];
    }
    function analyseBarFillByLuminance(bmp, filledIsBright = true, luminanceThreshold = 128, scanRow = -1) {
        if (!bmp || bmp.width === 0) return 0.0;
        const row = rowOf(bmp, scanRow);
        let last = -1;
        for (let x = 0; x < bmp.width; x++) {
            const o = (row * bmp.width + x) * 4;
            const lum = roundHalfEven(bmp.data[o] * 0.299 + bmp.data[o + 1] * 0.587 + bmp.data[o + 2] * 0.114);
            if (filledIsBright ? lum >= luminanceThreshold : lum < luminanceThreshold) last = x;
        }
        return last < 0 ? 0.0 : (last + 1) / bmp.width;
    }
    function autoDetectFilledColour(bmp, sampleWidth = 10, scanRow = -1) {
        if (!bmp) return null;
        const row = rowOf(bmp, scanRow);
        const sw = Math.min(sampleWidth, bmp.width);
        let r = 0, g = 0, b = 0;
        for (let x = 0; x < sw; x++) {
            const o = (row * bmp.width + x) * 4;
            r += bmp.data[o]; g += bmp.data[o + 1]; b += bmp.data[o + 2];
        }
        return [Math.trunc(r / sw), Math.trunc(g / sw), Math.trunc(b / sw)];
    }
    function roundHalfEven(d) {
        const f = Math.floor(d), diff = d - f;
        if (diff > 0.5) return f + 1;
        if (diff < 0.5) return f;
        return f % 2 === 0 ? f : f + 1;
    }

    return {
        analyseBarFill, analyseHpStamBar, analyseBarFillByColour, analyseBarFillFast,
        analyseBarFillMultiRow, analyseBarFillByLuminance, autoDetectFilledColour,
    };
});
