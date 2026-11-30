/*
 * vb.js - small emulations of VB.NET / .NET Framework runtime behaviour that the
 * original WurmShare relied on implicitly (CInt conversions, banker's rounding,
 * OrdinalIgnoreCase comparison, "P0" / "0.0" number formatting).
 *
 * UMD: usable from Node (main process / tests) and from classic <script> tags.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.VB = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /** VB CInt(Double): round half to even, OverflowException outside Int32. */
    function cintDouble(d) {
        if (Number.isNaN(d)) throw new VbError('OverflowException', 'Arithmetic operation resulted in an overflow.');
        const f = Math.floor(d);
        const diff = d - f;
        let r;
        if (diff > 0.5) r = f + 1;
        else if (diff < 0.5) r = f;
        else r = (f % 2 === 0) ? f : f + 1;
        if (r > 2147483647 || r < -2147483648) throw new VbError('OverflowException', 'Arithmetic operation resulted in an overflow.');
        return r === 0 ? 0 : r;   // no negative zero
    }

    class VbError extends Error {
        constructor(type, message) { super(message); this.name = type; }
    }

    /**
     * VB's implicit String -> Integer conversion (Conversions.ToInteger(String)),
     * as hit by `Dim x As Integer = GetIniValue(...)` in LoadAllUserSettings.
     * Accepts &H / &O prefixes and the permissive Double grammar, rounds to even,
     * and throws InvalidCastException for anything unparsable (including "").
     */
    function cintString(s) {
        if (s === null || s === undefined) s = '';
        const t = String(s).trim();
        const hex = /^&[hH]([0-9A-Fa-f]+)$/.exec(t);
        if (hex) return toInt32Wrap(parseInt(hex[1], 16));
        const oct = /^&[oO]([0-7]+)$/.exec(t);
        if (oct) return toInt32Wrap(parseInt(oct[1], 8));
        const d = parseVbDouble(t);
        if (d === null) {
            throw new VbError('InvalidCastException', `Conversion from string "${s}" to type 'Integer' is not valid.`);
        }
        return cintDouble(d);
    }

    function toInt32Wrap(n) {
        // CInt(Long) with overflow check for values that do not fit
        if (n > 0xFFFFFFFF) throw new VbError('OverflowException', 'Arithmetic operation resulted in an overflow.');
        return n | 0;
    }

    /** Permissive Double.Parse(NumberStyles.Any-ish, invariant digits). Returns null if invalid. */
    function parseVbDouble(t) {
        let s = t.replace(/\s+/g, '');
        if (s === '') return null;
        let neg = false;
        if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
        if (/^[+-]/.test(s)) { neg = neg !== (s[0] === '-'); s = s.slice(1); }
        else if (/[+-]$/.test(s)) { neg = neg !== (s[s.length - 1] === '-'); s = s.slice(0, -1); }
        s = s.replace(/^[$¤]/, '');
        if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d*)?([eE][+-]?\d+)?$/.test(s) || !/\d/.test(s.split(/[eE]/)[0])) return null;
        const v = parseFloat(s.replace(/,/g, ''));
        if (!Number.isFinite(v)) return null;
        return neg ? -v : v;
    }

    /**
     * String.Equals(a, b, StringComparison.OrdinalIgnoreCase).
     * .NET upper-cases each UTF-16 code unit with the invariant simple mapping;
     * JS full-case mappings that expand (e.g. 'ß' -> 'SS') are kept as-is.
     */
    function upperInvariantSimple(s) {
        let out = '';
        for (const ch of s) {
            const u = ch.toUpperCase();
            out += (u.length === ch.length) ? u : ch;
        }
        return out;
    }
    function equalsOrdinalIgnoreCase(a, b) {
        if (a === b) return true;
        if (a === null || a === undefined || b === null || b === undefined) return false;
        if (a.length !== b.length) return false;
        return upperInvariantSimple(a) === upperInvariantSimple(b);
    }

    /**
     * Digits of |d| the way .NET Framework's number formatter sees a Double:
     * 15 significant digits, then string-based rounding (half away from zero).
     * Returns { digits: "84500...", exp } meaning 0.digits x 10^exp.
     */
    function doubleToNumber15(d) {
        const a = Math.abs(d);
        if (a === 0) return { digits: '', exp: 0 };
        const e = a.toExponential(14);             // d.dddddddddddddde+X  (15 sig digits)
        const [mant, ex] = e.split('e');
        let digits = mant.replace('.', '').replace(/0+$/, '');
        return { digits, exp: parseInt(ex, 10) + 1 };
    }

    /** Round a {digits,exp} decimal to `decimals` fractional digits (half away from zero) and render. */
    function renderFixed(num, decimals, neg, decSep) {
        let { digits, exp } = num;
        const keep = exp + decimals;               // number of digits to keep
        if (keep < 0) { digits = ''; exp = 0; }
        else if (digits.length > keep) {
            const roundUp = digits.charCodeAt(keep) >= 53;  // '5'
            digits = digits.slice(0, keep);
            if (roundUp) {
                let i = digits.length - 1, arr = digits.split('');
                while (i >= 0) {
                    if (arr[i] === '9') { arr[i] = '0'; i--; }
                    else { arr[i] = String.fromCharCode(arr[i].charCodeAt(0) + 1); break; }
                }
                digits = arr.join('');
                if (i < 0) { digits = '1' + digits; exp += 1; }
            }
            digits = digits.replace(/0+$/, '');
        }
        let intPart, fracPart;
        if (exp > 0) {
            intPart = digits.slice(0, exp).padEnd(exp, '0');
            fracPart = digits.slice(exp);
        } else {
            intPart = '0';
            fracPart = '0'.repeat(-exp) + digits;
        }
        intPart = intPart.replace(/^0+(?=\d)/, '') || '0';
        fracPart = fracPart.slice(0, decimals).padEnd(decimals, '0');
        const isZero = /^0*$/.test(intPart + fracPart);
        const body = decimals > 0 ? intPart + decSep + fracPart : intPart;
        return (neg && !isZero ? '-' : '') + body;
    }

    /** $"{x:P0}" on .NET Framework / Windows NLS en-US: "85 %". */
    function formatP0(d, percentPattern) {
        if (Number.isNaN(d)) return 'NaN';
        if (d === Infinity) return 'Infinity';
        if (d === -Infinity) return '-Infinity';
        const num = doubleToNumber15(d);
        if (num.digits !== '') num.exp += 2;       // x100
        const s = renderFixed(num, 0, d < 0, '.');
        const pattern = percentPattern || '{n} %';
        if (s.startsWith('-')) return '-' + pattern.replace('{n}', s.slice(1));
        return pattern.replace('{n}', s);
    }

    /** $"{x:0.0}" custom format (one decimal, half away from zero). */
    function format0_0(d, decSep) {
        if (Number.isNaN(d)) return 'NaN';
        const num = doubleToNumber15(d);
        return renderFixed(num, 1, d < 0, decSep || '.');
    }

    /** Decimal.ToString("F0") for NumericUpDown display (half away from zero). */
    function formatDecimalF0(v) {
        const num = doubleToNumber15(v);
        return renderFixed(num, 0, v < 0, '.');
    }

    /** CStr(Decimal) - invariant-ish general format without trailing zeros. */
    function cstrDecimal(v) {
        if (Number.isInteger(v)) return String(v);
        return String(Number(v.toPrecision(15)));
    }

    return {
        VbError, cintDouble, cintString, parseVbDouble, equalsOrdinalIgnoreCase,
        formatP0, format0_0, formatDecimalF0, cstrDecimal, upperInvariantSimple,
    };
});
