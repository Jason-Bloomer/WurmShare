/*
 * painters.js - canvas ports of the owner-drawn WinForms controls:
 *   BorderPanel.OnPaint    (tiled/stretched border images + corners)
 *   PartySubPanel.OnPaint  (GDI+ party member panel)
 *
 * GDI+ geometry is reproduced by translating the canvas by (0.5, 0.5):
 * GDI+'s default PixelOffsetMode puts pixel centres on integer coordinates,
 * so 1px pens on integer lines are crisp and anti-aliased fills straddle half
 * pixels at their edges - exactly what this translation yields in canvas.
 */
(function (root) {
    'use strict';
    const L = root.Layouts, VB = root.VB;

    const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
    const rgba = (a, c) => `rgba(${c[0]},${c[1]},${c[2]},${a / 255})`;

    // ── BorderPanel ──────────────────────────────────────────────────────────
    function paintBorderPanel(canvas, w, h, back, imgs) {
        const ctx = setupCanvas(canvas, w, h);
        ctx.fillStyle = rgb(back);
        ctx.fillRect(0, 0, w, h);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'low';           // GDI+ default: bilinear
        const { CornerTL, CornerTR, CornerBL, CornerBR, EdgeTop, EdgeBottom, EdgeLeft, EdgeRight } = imgs;
        const cw = CornerTL ? CornerTL.naturalWidth : 0;
        const ch = CornerTL ? CornerTL.naturalHeight : 0;
        if (EdgeTop || EdgeBottom) {
            let x = cw;
            while (x < w - cw) {
                const drawWidth = Math.min(EdgeTop.naturalWidth, w - cw - x);
                if (EdgeTop) ctx.drawImage(EdgeTop, 0, 0, drawWidth, EdgeTop.naturalHeight, x - 8, 0, drawWidth + 16, ch);
                if (EdgeBottom) ctx.drawImage(EdgeBottom, 0, 0, drawWidth, EdgeBottom.naturalHeight, x - 8, h - ch, drawWidth + 16, ch);
                x += EdgeTop.naturalWidth;
            }
        }
        if (EdgeLeft || EdgeRight) {
            let y = ch;
            while (y < h - ch) {
                const drawHeight = Math.min(EdgeLeft.naturalHeight, h - ch - y);
                if (EdgeLeft) ctx.drawImage(EdgeLeft, 0, 0, EdgeLeft.naturalWidth, drawHeight, 0, y - 8, cw, drawHeight + 16);
                if (EdgeRight) ctx.drawImage(EdgeRight, 0, 0, EdgeRight.naturalWidth, drawHeight, w - cw, y - 8, cw, drawHeight + 16);
                y += EdgeLeft.naturalHeight;
            }
        }
        if (CornerTL) ctx.drawImage(CornerTL, 0, 0);
        if (CornerTR) ctx.drawImage(CornerTR, w - cw, 0);
        if (CornerBL) ctx.drawImage(CornerBL, 0, h - ch);
        if (CornerBR) ctx.drawImage(CornerBR, w - cw, h - ch);
    }

    function setupCanvas(canvas, w, h) {
        const dpr = canvas.ownerDocument.defaultView.devicePixelRatio || 1;
        const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr));
        if (canvas.width !== pw) canvas.width = pw;
        if (canvas.height !== ph) canvas.height = ph;
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return ctx;
    }

    // ── PartySubPanel ────────────────────────────────────────────────────────
    const C = {
        Background: [30, 30, 35], Border: [80, 80, 90], NameText: [220, 220, 220],
        HiBackground: [80, 30, 30], HiBorder: [220, 80, 80], HiNameText: [255, 120, 120],
        StunBackground: [80, 80, 30], StunBorder: [220, 220, 80], StunNameText: [255, 255, 120],
        EncBackground: [30, 80, 30], EncBorder: [80, 220, 80], EncNameText: [120, 255, 120],
        HealthFill: [180, 60, 60], HealthEmpty: [40, 40, 40], StaminaFill: [60, 180, 90],
        Water: [60, 140, 220], Food: [190, 130, 60], SustEmptyBg: [35, 35, 35],
        Favor: [160, 100, 220], FavorBg: [35, 35, 35],
        NumpadBg: [40, 40, 50], NumpadBorder: [70, 70, 80], NumpadText: [200, 200, 200],
        Stance: [[210, 60, 60], [220, 200, 70], [70, 130, 220]],
        ShelterOn: [195, 195, 205], CooldownFill: [220, 80, 80], CooldownBg: [35, 35, 35],
        NumpadSel: [60, 200, 80], White: [255, 255, 255],
    };
    const P = L.SubPanel;
    // Segoe UI metrics (unitsPerEm 2048, winAscent 2210, winDescent 514) - Selawik matches them.
    const SEGOE_FAMILY = '"Segoe UI", Selawik, sans-serif';
    const ASCENT = 2210 / 2048, LINE = 2724 / 2048;
    const ptToPx = (pt) => pt * 96 / 72;
    const FONT_NAME = { px: ptToPx(8.5), bold: true };
    const FONT_TINY = { px: ptToPx(6.5), bold: false };

    const clamp01 = (v) => Math.max(0.0, Math.min(1.0, v));
    const cint = (d) => VB.cintDouble(d);

    function roundRectPath(ctx, x, y, w, h, radius) {
        const d = radius * 2, r = radius, right = x + w, bottom = y + h;
        ctx.beginPath();
        ctx.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
        ctx.arc(right - d + r, y + r, r, 1.5 * Math.PI, 2 * Math.PI);
        ctx.arc(right - d + r, bottom - d + r, r, 0, 0.5 * Math.PI);
        ctx.arc(x + r, bottom - d + r, r, 0.5 * Math.PI, Math.PI);
        ctx.closePath();
    }
    function fillRoundRect(ctx, color, x, y, w, h, radius) { roundRectPath(ctx, x, y, w, h, radius); ctx.fillStyle = color; ctx.fill(); }
    function drawRoundRect(ctx, color, x, y, w, h, radius) { roundRectPath(ctx, x, y, w, h, radius); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.stroke(); }

    /**
     * Graphics.DrawString(text, font, brush, RectangleF, StringFormat) - with GDI+'s
     * 1/6-em lead/trail padding, line-height centring, word wrap and clipping.
     */
    function drawString(ctx, text, font, color, rx, ry, rw, rh, align, lineAlign) {
        const em = font.px;
        ctx.save();
        ctx.beginPath(); ctx.rect(rx - 0.5, ry - 0.5, rw, rh); ctx.clip();
        ctx.font = `${font.bold ? 'bold ' : ''}${em}px ${SEGOE_FAMILY}`;
        ctx.fillStyle = color;
        ctx.textBaseline = 'alphabetic';
        const pad = em / 6;
        const avail = rw - 2 * pad;
        const lines = wrapText(ctx, String(text), avail);
        const lineH = LINE * em;
        const total = lineH * lines.length;
        let top = ry;
        if (lineAlign === 'center') top = ry + (rh - total) / 2;
        else if (lineAlign === 'far') top = ry + rh - total;
        lines.forEach((ln, i) => {
            const width = ctx.measureText(ln).width;
            let x = rx + pad;
            if (align === 'center') x = rx + (rw - width) / 2;
            else if (align === 'far') x = rx + rw - pad - width;
            ctx.fillText(ln, x - 0.5, top + i * lineH + ASCENT * em - 0.5);
        });
        ctx.restore();
    }
    function wrapText(ctx, text, avail) {
        if (ctx.measureText(text).width <= avail || avail <= 0) return [text];
        const words = text.split(/(\s+)/);
        const lines = [];
        let cur = '';
        for (const w of words) {
            const t = cur + w;
            if (ctx.measureText(t).width <= avail || cur === '') {
                if (cur === '' && ctx.measureText(w).width > avail) {   // break a long word by characters
                    let piece = '';
                    for (const ch of w) {
                        if (ctx.measureText(piece + ch).width > avail && piece) { lines.push(piece); piece = ''; }
                        piece += ch;
                    }
                    cur = piece;
                } else cur = t;
            } else { lines.push(cur.replace(/\s+$/, '')); cur = w.replace(/^\s+/, ''); }
        }
        if (cur) lines.push(cur);
        return lines;
    }

    function paintPartySubPanel(canvas, W, H, data, fmt) {
        const ctx = setupCanvas(canvas, W, H);
        let bg, border, nameText;
        if (data.IsInCombat === true) { bg = C.HiBackground; border = C.HiBorder; nameText = C.HiNameText; }
        else if (data.IsStunned === true) { bg = C.StunBackground; border = C.StunBorder; nameText = C.StunNameText; }
        else if (data.IsEncumbered === true) { bg = C.EncBackground; border = C.EncBorder; nameText = C.EncNameText; }
        else { bg = C.Background; border = C.Border; nameText = C.NameText; }
        ctx.fillStyle = rgb(bg);                       // Me.BackColor = DrawColorBackground
        ctx.fillRect(0, 0, W, H);
        ctx.translate(0.5, 0.5);                       // GDI+ pixel model (see header)

        let cursor = P.Padding;
        const contentW = W - P.Padding * 2;
        drawRoundRect(ctx, rgb(border), 0, 0, W - 1, H - 1, P.CornerRadius);

        drawString(ctx, data.PlayerName, FONT_NAME, rgb(nameText), P.Padding, cursor, contentW, P.NameHeight, 'near', 'near');
        cursor += P.NameHeight + P.RowGap;

        const MarginRight = (P.NumpadCellSize + 2) * 3;
        const barW = contentW - MarginRight;
        drawHealthStaminaBar(ctx, data, P.Padding, cursor, barW, P.BarHeight, fmt);
        cursor += P.BarHeight + P.RowGap;
        if (data.FavorEnabled === true) {
            drawFavorBar(ctx, data, P.Padding, cursor, barW, P.FavorBarHeight, fmt);
            cursor += P.FavorBarHeight + P.RowGap;
        }
        drawWaterFoodBar(ctx, data, P.Padding, cursor, barW, P.ThinBarHeight, fmt);
        cursor += P.ThinBarHeight + P.RowGap;
        drawCooldownBar(ctx, data, P.Padding, cursor, barW, P.CooldownBarHeight, fmt);
        cursor += P.CooldownBarHeight + P.RowGap;

        const numpadW = P.NumpadCellSize * 3, numpadH = P.NumpadCellSize * 3;
        const numpadX = barW + 12;
        const numpadY = P.Padding + 2;
        drawCombatStance(ctx, data, numpadX, numpadY);
        drawShelterBars(ctx, data, numpadX, numpadY, numpadW, numpadH);
        drawNumpadGrid(ctx, data, numpadX, numpadY, numpadW, numpadH);
    }

    function drawHealthStaminaBar(ctx, d, x, y, w, h, fmt) {
        const damageX = cint(w * clamp01(d.HealthPercent));
        const stamRatio = d.HealthPercent > 0 ? clamp01(d.StaminaPercent / d.HealthPercent) : 0.0;
        const stamW = cint(damageX * stamRatio);
        fillRoundRect(ctx, rgb(C.HealthEmpty), x, y, w, h, P.CornerRadius);
        if (stamW > 0) fillRoundRect(ctx, rgb(C.StaminaFill), x, y, stamW, h, P.CornerRadius);
        const damageW = w - damageX;
        if (damageW > 0) fillRoundRect(ctx, rgb(C.HealthFill), x + damageX, y, damageW, h, P.CornerRadius);
        drawRoundRect(ctx, rgb(C.Border), x, y, w - 1, h - 1, P.CornerRadius);
        drawString(ctx, 'STA ' + fmt.p0(d.StaminaPercent), FONT_TINY, rgb(C.White), x + 2, y, w / 2, h, 'near', 'center');
        drawString(ctx, 'HP ' + fmt.p0(d.HealthPercent), FONT_TINY, rgb(C.White), x, y, w - 2, h, 'far', 'center');
    }

    function drawWaterFoodBar(ctx, d, x, y, w, h, fmt) {
        const halfW = Math.trunc((w - 1) / 2);
        fillRoundRect(ctx, rgb(C.SustEmptyBg), x, y, halfW, h, P.CornerRadius);
        const waterFillW = cint(halfW * clamp01(d.WaterPercent));
        if (waterFillW > 0) fillRoundRect(ctx, rgb(C.Water), x, y, waterFillW, h, P.CornerRadius);
        drawRoundRect(ctx, rgb(C.Border), x, y, halfW - 1, h - 1, P.CornerRadius);
        drawString(ctx, 'W ' + fmt.p0(d.WaterPercent), FONT_TINY, rgb(C.White), x, y, halfW, h, 'center', 'center');
        const foodX = x + halfW + 1, foodW = w - halfW - 1;
        fillRoundRect(ctx, rgb(C.SustEmptyBg), foodX, y, foodW, h, P.CornerRadius);
        const foodFillW = cint(foodW * clamp01(d.FoodPercent));
        if (foodFillW > 0) fillRoundRect(ctx, rgb(C.Food), foodX, y, foodFillW, h, P.CornerRadius);
        drawRoundRect(ctx, rgb(C.Border), foodX, y, foodW - 1, h - 1, P.CornerRadius);
        drawString(ctx, 'F ' + fmt.p0(d.FoodPercent), FONT_TINY, rgb(C.White), foodX, y, foodW, h, 'center', 'center');
    }

    function drawFavorBar(ctx, d, x, y, w, h, fmt) {
        fillRoundRect(ctx, rgb(C.FavorBg), x, y, w, h, P.CornerRadius);
        const fillW = cint(w * clamp01(d.FavorPercent));
        if (fillW > 0) fillRoundRect(ctx, rgb(C.Favor), x, y, fillW, h, P.CornerRadius);
        drawRoundRect(ctx, rgb(C.Border), x, y, w - 1, h - 1, P.CornerRadius);
        drawString(ctx, 'FAVOR  ' + fmt.p0(d.FavorPercent), FONT_TINY, rgb(C.White), x, y, w, h, 'center', 'center');
    }

    const DISPLAY_ORDER = [7, 8, 9, 4, 5, 6, 1, 2, 3];
    const keyToIndex = (k) => (k >= 1 && k <= 9 && Number.isInteger(k)) ? k - 1 : -1;
    function drawNumpadGrid(ctx, d, x, y, w, h) {
        const cellW = Math.trunc(w / 3), cellH = Math.trunc(h / 3);
        const selectedIdx = keyToIndex(d.SelectedNumpadKey);
        for (let i = 0; i < 9; i++) {
            const col = i % 3, row = Math.trunc(i / 3);
            const cx = x + col * cellW, cy = y + row * cellH;
            const isSelected = keyToIndex(DISPLAY_ORDER[i]) === selectedIdx && d.SelectedNumpadKey !== -1;
            fillRoundRect(ctx, rgb(isSelected ? C.NumpadSel : C.NumpadBg), cx, cy, cellW - 1, cellH - 1, 2);
            drawRoundRect(ctx, rgb(C.NumpadBorder), cx, cy, cellW - 1, cellH - 1, 2);
        }
    }
    function drawCombatStance(ctx, d, numpadX, numpadY) {
        const cellW = P.StanceCellW;
        const cellH = VB.cintDouble(P.NumpadCellSize / 2);
        const totalW = cellW * 3;
        const startX = numpadX - P.ShelterBarGap - P.ShelterBarThickness - P.StanceGap - totalW;
        for (let i = 0; i < 3; i++) {
            const cx = startX + i * cellW;
            const isOn = d.CombatStance === i + 1;
            fillRoundRect(ctx, rgb(isOn ? C.Stance[i] : C.NumpadBg), cx, numpadY, cellW - 1, cellH - 1, 2);
            drawRoundRect(ctx, rgb(C.NumpadBorder), cx, numpadY, cellW - 1, cellH - 1, 2);
        }
    }
    function drawShelterBars(ctx, d, nx, ny, nw, nh) {
        const t = P.ShelterBarThickness, gap = P.ShelterBarGap;
        const bars = [
            [nx, ny - gap - t, nw, t], [nx + nw + gap, ny, t, nh],
            [nx, ny + nh + gap, nw, t], [nx - gap - t, ny, t, nh],
        ];
        bars.forEach((r, i) => {
            ctx.fillStyle = rgb(d.ShelterDirection === i + 1 ? C.ShelterOn : C.NumpadBg);
            ctx.fillRect(r[0], r[1], r[2], r[3]);
            ctx.strokeStyle = rgb(C.NumpadBorder); ctx.lineWidth = 1;
            ctx.strokeRect(r[0], r[1], r[2] - 1, r[3] - 1);
        });
    }
    function drawCooldownBar(ctx, d, x, y, w, h, fmt) {
        fillRoundRect(ctx, rgb(C.CooldownBg), x, y, w, h, P.CornerRadius);
        if (d.CooldownActive && d.CooldownTotalMs > 0) {
            const fraction = clamp01(d.CooldownRemainingMs / d.CooldownTotalMs);
            const fillW = cint(w * fraction);
            if (fillW > 0) fillRoundRect(ctx, rgb(C.CooldownFill), x, y, fillW, h, P.CornerRadius);
            const secRemaining = d.CooldownRemainingMs / 1000.0;
            drawString(ctx, 'CD ' + fmt.f1(secRemaining) + 's', FONT_TINY, rgb(C.White), x, y, w, h, 'center', 'center');
        } else {
            drawString(ctx, 'CD ready', FONT_TINY, rgba(100, [200, 200, 200]), x, y, w, h, 'center', 'center');
        }
        drawRoundRect(ctx, rgb(C.Border), x, y, w - 1, h - 1, P.CornerRadius);
    }

    root.Painters = { paintBorderPanel, paintPartySubPanel, setupCanvas };
})(typeof self !== 'undefined' ? self : this);
