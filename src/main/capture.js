/*
 * capture.js - Graphics.CopyFromScreen replacement.
 *
 * Captures screen rectangles given in Electron DIP coordinates and returns
 * RGBA bitmaps at PHYSICAL pixel resolution (what CopyFromScreen returns), so
 * the bar analysers see the same pixels the WinForms build saw.
 *
 * Backends:
 *   native   - node-screenshots (Rust/xcap; GDI on Windows, CoreGraphics on
 *              macOS, X11 on Linux). Fast, no prompts. Default.
 *   electron - desktopCapturer thumbnails at native resolution. Fallback when
 *              the native module is unavailable or fails.
 * Pixels outside every monitor come back black, like CopyFromScreen.
 */
'use strict';
const { screen, desktopCapturer } = require('electron');

let nativeMod = null;
try { nativeMod = require('node-screenshots'); } catch (_) { nativeMod = null; }

class ScreenCapture {
    constructor() {
        this.backend = (nativeMod && process.env.WURMSHARE_CAPTURE !== 'electron') ? 'native' : 'electron';
        this.lastError = null;
    }

    /** @param {Array<[string,{x,y,w,h}]>} list  -> Promise<{[key]: {width,height,data}}> */
    async captureRegions(list) {
        const displays = screen.getAllDisplays();
        // Physical target rects per region, and which displays they touch.
        const jobs = list.map(([key, r]) => ({ key, r, parts: [] }));
        const needed = new Map();
        for (const job of jobs) {
            const { r } = job;
            // Output bitmap size: physical size on the display holding the rect origin.
            const home = screen.getDisplayNearestPoint({ x: Math.floor(r.x), y: Math.floor(r.y) });
            const s = home.scaleFactor || 1;
            job.outW = Math.max(1, Math.round(r.w * s));
            job.outH = Math.max(1, Math.round(r.h * s));
            for (const d of displays) {
                const b = d.bounds;
                const ix = Math.max(r.x, b.x), iy = Math.max(r.y, b.y);
                const ax = Math.min(r.x + r.w, b.x + b.width), ay = Math.min(r.y + r.h, b.y + b.height);
                if (ax <= ix || ay <= iy) continue;
                job.parts.push({ d, ix, iy, ax, ay });
                needed.set(d.id, d);
            }
        }
        const frames = await this._grab([...needed.values()]);
        const out = {};
        for (const job of jobs) {
            const bmp = { width: job.outW, height: job.outH, data: Buffer.alloc(job.outW * job.outH * 4) };
            for (let i = 3; i < bmp.data.length; i += 4) bmp.data[i] = 255;   // opaque black
            for (const p of job.parts) {
                const f = frames.get(p.d.id);
                if (!f) continue;
                blit(f, p, job, bmp);
            }
            out[job.key] = bmp;
        }
        return out;
    }

    async _grab(displays) {
        const frames = new Map();
        if (displays.length === 0) return frames;
        if (this.backend === 'native') {
            try {
                const monitors = nativeMod.Monitor.all();
                await Promise.all(displays.map(async (d) => {
                    const m = matchMonitor(monitors, d);
                    if (!m) return;
                    const img = await m.captureImage();
                    frames.set(d.id, { width: img.width, height: img.height, data: await img.toRaw(), order: 'rgba', d });
                }));
                return frames;
            } catch (e) {
                this.lastError = e;
                this.backend = 'electron';          // fall back permanently for this session
            }
        }
        let maxW = 1, maxH = 1;
        for (const d of displays) {
            maxW = Math.max(maxW, Math.round(d.bounds.width * d.scaleFactor));
            maxH = Math.max(maxH, Math.round(d.bounds.height * d.scaleFactor));
        }
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxW, height: maxH } });
        for (const d of displays) {
            const src = sources.find(s => String(s.display_id) === String(d.id)) || (sources.length === 1 ? sources[0] : null);
            if (!src || src.thumbnail.isEmpty()) continue;
            const size = src.thumbnail.getSize();
            frames.set(d.id, { width: size.width, height: size.height, data: src.thumbnail.toBitmap(), order: 'bgra', d });
        }
        return frames;
    }
}

function matchMonitor(monitors, d) {
    const near = (a, b) => Math.abs(a - b) <= 1;
    if (process.platform === 'darwin') {
        return monitors.find(m => near(m.x(), d.bounds.x) && near(m.y(), d.bounds.y)) || null;
    }
    const o = d.nativeOrigin || { x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor };
    return monitors.find(m => near(m.x(), o.x) && near(m.y(), o.y))
        || monitors.find(m => near(m.x(), d.bounds.x) && near(m.y(), d.bounds.y))
        || (monitors.length === 1 ? monitors[0] : null);
}

/** Copy the part of frame `f` covering DIP rect p into the job's output bitmap. */
function blit(f, p, job, bmp) {
    const b = p.d.bounds;
    const sx = f.width / b.width, sy = f.height / b.height;          // frame px per DIP
    const ox = job.outW / job.r.w, oy = job.outH / job.r.h;          // output px per DIP
    const dx0 = Math.round((p.ix - job.r.x) * ox), dy0 = Math.round((p.iy - job.r.y) * oy);
    const dx1 = Math.round((p.ax - job.r.x) * ox), dy1 = Math.round((p.ay - job.r.y) * oy);
    for (let y = dy0; y < dy1; y++) {
        const dipY = job.r.y + (y + 0.5) / oy;
        const fy = Math.min(f.height - 1, Math.max(0, Math.floor((dipY - b.y) * sy)));
        for (let x = dx0; x < dx1; x++) {
            const dipX = job.r.x + (x + 0.5) / ox;
            const fx = Math.min(f.width - 1, Math.max(0, Math.floor((dipX - b.x) * sx)));
            const si = (fy * f.width + fx) * 4, di = (y * job.outW + x) * 4;
            if (f.order === 'bgra') {
                bmp.data[di] = f.data[si + 2]; bmp.data[di + 1] = f.data[si + 1]; bmp.data[di + 2] = f.data[si];
            } else {
                bmp.data[di] = f.data[si]; bmp.data[di + 1] = f.data[si + 1]; bmp.data[di + 2] = f.data[si + 2];
            }
            bmp.data[di + 3] = 255;
        }
    }
}

module.exports = { ScreenCapture };
