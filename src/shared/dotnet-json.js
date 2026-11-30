/*
 * dotnet-json.js
 * ===========================================================================
 * Byte-for-byte emulation of the parts of System.Text.Json that WurmShare uses
 * for its wire format, as it behaves inside the original .NET Framework 4.8
 * build (System.Text.Json 10.0.3, lib/net462):
 *
 *  WRITER
 *   - property order = declaration order, compact (no whitespace)
 *   - strings escaped with JavaScriptEncoder.Default: everything outside
 *     printable ASCII, plus " & ' + < > ` and DEL, becomes \uXXXX (upper-case
 *     hex); \b \t \n \f \r \\ use their short forms
 *   - Double written with ToString("G17", InvariantCulture)  (the net462 code
 *     path - verified by IL inspection of TryFormatDouble)
 *   - NaN / Infinity -> ArgumentException (serialization fails)
 *
 *  READER (strict RFC 8259, like Utf8JsonReader with default options)
 *   - no comments / trailing commas / leading zeros, max depth 64
 *   - numbers kept as raw text so Int32 targets reject 1.0 / 1e2 / overflow
 *     exactly as JsonSerializer does
 * ===========================================================================
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.DotNetJson = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    class JsonException extends Error {
        constructor(message) { super(message); this.name = 'JsonException'; }
    }

    // ── Writer ──────────────────────────────────────────────────────────────

    const SHORT = { 0x08: '\\b', 0x09: '\\t', 0x0A: '\\n', 0x0C: '\\f', 0x0D: '\\r', 0x5C: '\\\\' };
    const HTML_SENSITIVE = new Set([0x22, 0x26, 0x27, 0x2B, 0x3C, 0x3E, 0x60]);

    function hex4(c) { return '\\u' + c.toString(16).toUpperCase().padStart(4, '0'); }

    function escapeString(s) {
        let out = '"';
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            if (c >= 0xD800 && c <= 0xDBFF) {
                const n = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
                if (n >= 0xDC00 && n <= 0xDFFF) { out += hex4(c) + hex4(n); i++; continue; }
                throw invalidUtf16();
            }
            if (c >= 0xDC00 && c <= 0xDFFF) throw invalidUtf16();
            if (SHORT[c] !== undefined) { out += SHORT[c]; continue; }
            if (c < 0x20 || c >= 0x7F || HTML_SENSITIVE.has(c)) { out += hex4(c); continue; }
            out += s[i];
        }
        return out + '"';
    }
    function invalidUtf16() {
        const e = new Error('Cannot encode invalid UTF-16 text as JSON. Invalid surrogate value: \'0x' + '\'.');
        e.name = 'ArgumentException';
        return e;
    }

    /** Double.ToString("G17", CultureInfo.InvariantCulture) on .NET Framework. */
    function formatDoubleG17(d) {
        if (!Number.isFinite(d)) {
            const e = new Error(`.NET number values such as positive and negative infinity cannot be written as valid JSON. To make it work when using 'JsonSerializer', consider specifying 'JsonNumberHandling.AllowNamedFloatingPointLiterals' (see https://docs.microsoft.com/dotnet/api/system.text.json.serialization.jsonnumberhandling).`);
            e.name = 'ArgumentException';
            throw e;
        }
        if (d === 0) return '0';                    // .NET Framework prints -0.0 as "0"
        const neg = d < 0;
        const [mant, ex] = Math.abs(d).toExponential(16).split('e');
        let digits = mant.replace('.', '').replace(/0+$/, '');
        const exp = parseInt(ex, 10);               // scientific exponent
        let body;
        if (exp > -5 && exp < 17) {
            if (exp >= 0) {
                const intPart = digits.slice(0, exp + 1).padEnd(exp + 1, '0');
                const frac = digits.slice(exp + 1);
                body = frac ? intPart + '.' + frac : intPart;
            } else {
                body = '0.' + '0'.repeat(-exp - 1) + digits;
            }
        } else {
            const m = digits.length > 1 ? digits[0] + '.' + digits.slice(1) : digits;
            const ae = Math.abs(exp);
            body = m + 'E' + (exp < 0 ? '-' : '+') + (ae < 10 ? '0' + ae : String(ae));
        }
        return (neg ? '-' : '') + body;
    }

    /** Shortest round-trip format (what .NET Core 3.0+ would write) - test helper only. */
    function formatDoubleShortest(d) {
        if (d === 0) return Object.is(d, -0) ? '-0' : '0';
        let s = String(d);
        if (s.includes('e')) {
            const [m, e] = s.split('e');
            const n = parseInt(e, 10);
            s = m + 'E' + (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(2, '0');
        }
        return s;
    }

    /**
     * Serialize per a schema: [[name, kind], ...] where kind is
     * 'string' | 'bool' | 'double' | 'int' | 'int[]'.
     */
    function serialize(obj, schema, opts) {
        const fmtD = (opts && opts.doubleFormat === 'shortest') ? formatDoubleShortest : formatDoubleG17;
        const parts = [];
        for (const [name, kind] of schema) {
            const v = obj[name];
            let s;
            if (v === null || v === undefined) s = 'null';
            else if (kind === 'string') s = escapeString(String(v));
            else if (kind === 'bool') s = v ? 'true' : 'false';
            else if (kind === 'double') s = fmtD(v);
            else if (kind === 'int') s = String(v | 0);
            else if (kind === 'int[]') s = '[' + Array.from(v, x => String(x | 0)).join(',') + ']';
            else throw new Error('unknown kind ' + kind);
            parts.push(escapeString(name) + ':' + s);
        }
        return '{' + parts.join(',') + '}';
    }

    // ── Reader ──────────────────────────────────────────────────────────────

    const MAX_DEPTH = 64;

    function parse(text) {
        let i = 0;
        const n = text.length;
        const ws = () => { while (i < n) { const c = text.charCodeAt(i); if (c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0D) i++; else break; } };
        const fail = (msg) => { throw new JsonException(msg || `'${text[i] === undefined ? 'EOF' : text[i]}' is an invalid start of a value. LineNumber: 0 | BytePositionInLine: ${i}.`); };

        function value(depth) {
            ws();
            if (i >= n) fail('The input does not contain any JSON tokens.');
            const c = text[i];
            if (c === '{') return object(depth + 1);
            if (c === '[') return array(depth + 1);
            if (c === '"') return { t: 'str', raw: rawString() };
            if (c === 't') return literal('true', { t: 'bool', v: true });
            if (c === 'f') return literal('false', { t: 'bool', v: false });
            if (c === 'n') return literal('null', { t: 'null' });
            if (c === '-' || (c >= '0' && c <= '9')) return number();
            fail();
        }
        function literal(word, tok) {
            if (text.startsWith(word, i)) { i += word.length; return tok; }
            fail();
        }
        function number() {
            const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i, i + 400));
            if (!m) fail();
            i += m[0].length;
            const nx = text[i];
            if (nx !== undefined && /[0-9A-Za-z.+\-]/.test(nx)) fail();
            return { t: 'num', raw: m[0] };
        }
        function rawString() {
            const start = ++i;
            while (i < n) {
                const c = text.charCodeAt(i);
                if (c === 0x22) { const raw = text.slice(start, i); i++; return raw; }
                if (c < 0x20) fail();
                if (c === 0x5C) {
                    const e = text[i + 1];
                    if (e === 'u') { if (!/^[0-9A-Fa-f]{4}$/.test(text.slice(i + 2, i + 6))) fail(); i += 6; continue; }
                    if ('"\\/bfnrt'.includes(e)) { i += 2; continue; }
                    fail();
                }
                i++;
            }
            fail('Expected end of string, but instead reached end of data.');
        }
        function object(depth) {
            if (depth > MAX_DEPTH) fail(`The maximum configured depth of ${MAX_DEPTH} has been exceeded.`);
            i++;
            const entries = [];
            ws();
            if (text[i] === '}') { i++; return { t: 'obj', entries }; }
            for (;;) {
                ws();
                if (text[i] !== '"') fail();
                const key = rawString();
                ws();
                if (text[i] !== ':') fail();
                i++;
                const v = value(depth);
                entries.push([key, v]);
                ws();
                if (text[i] === ',') { i++; continue; }
                if (text[i] === '}') { i++; return { t: 'obj', entries }; }
                fail();
            }
        }
        function array(depth) {
            if (depth > MAX_DEPTH) fail(`The maximum configured depth of ${MAX_DEPTH} has been exceeded.`);
            i++;
            const items = [];
            ws();
            if (text[i] === ']') { i++; return { t: 'arr', items }; }
            for (;;) {
                items.push(value(depth));
                ws();
                if (text[i] === ',') { i++; continue; }
                if (text[i] === ']') { i++; return { t: 'arr', items }; }
                fail();
            }
        }

        const root = value(0);
        ws();
        if (i < n) fail(`'${text[i]}' is invalid after a single JSON value. Expected end of data.`);
        return root;
    }

    /** Unescape a raw JSON string body; rejects invalid UTF-16 like Utf8JsonReader.GetString(). */
    function decodeString(raw) {
        let out = '';
        for (let i = 0; i < raw.length; i++) {
            const ch = raw[i];
            if (ch !== '\\') { out += ch; continue; }
            const e = raw[++i];
            if (e === 'u') { out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16)); i += 4; }
            else out += ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[e];
        }
        for (let i = 0; i < out.length; i++) {
            const c = out.charCodeAt(i);
            if (c >= 0xD800 && c <= 0xDBFF) {
                const d = out.charCodeAt(i + 1);
                if (d >= 0xDC00 && d <= 0xDFFF) { i++; continue; }
                throw new JsonException('Cannot read invalid UTF-16 JSON text as string. Invalid surrogate value.');
            }
            if (c >= 0xDC00 && c <= 0xDFFF) throw new JsonException('Cannot read invalid UTF-16 JSON text as string. Invalid surrogate value.');
        }
        return out;
    }

    function typeErr(name, kind) {
        return new JsonException(`The JSON value could not be converted to ${kind}. Path: $.${name}`);
    }

    function readKind(tok, kind, name) {
        switch (kind) {
            case 'string':
                if (tok.t === 'null') return null;
                if (tok.t !== 'str') throw typeErr(name, 'System.String');
                return decodeString(tok.raw);
            case 'bool':
                if (tok.t !== 'bool') throw typeErr(name, 'System.Boolean');
                return tok.v;
            case 'double': {
                if (tok.t !== 'num') throw typeErr(name, 'System.Double');
                const d = parseFloat(tok.raw);
                if (!Number.isFinite(d)) throw typeErr(name, 'System.Double');
                return d;
            }
            case 'int':
                return readInt32(tok, name);
            case 'int[]':
                if (tok.t === 'null') return null;
                if (tok.t !== 'arr') throw typeErr(name, 'System.Int32[]');
                return tok.items.map(x => readInt32(x, name));
        }
        throw new Error('unknown kind ' + kind);
    }
    function readInt32(tok, name) {
        if (tok.t !== 'num' || !/^-?\d+$/.test(tok.raw)) throw typeErr(name, 'System.Int32');
        const v = Number(tok.raw);
        if (v > 2147483647 || v < -2147483648) throw typeErr(name, 'System.Int32');
        return v === 0 ? 0 : v;
    }

    /**
     * JsonSerializer.Deserialize<T>(json, { PropertyNameCaseInsensitive = true }).
     * Returns a plain object holding only the properties present in the JSON
     * (the caller starts from a default instance and assigns them in order),
     * or null for a JSON `null` root.
     */
    function deserialize(text, schema, upperFn) {
        const root = parse(text);
        if (root.t === 'null') return null;
        if (root.t !== 'obj') throw new JsonException('The JSON value could not be converted to the target type. Path: $');
        const byUpper = new Map(schema.map(([nm, kind]) => [upperFn(nm), [nm, kind]]));
        const assigned = [];
        for (const [rawKey, tok] of root.entries) {
            const key = decodeString(rawKey);
            const hit = byUpper.get(upperFn(key));
            if (!hit) continue;                     // unknown member: skipped
            assigned.push([hit[0], readKind(tok, hit[1], key)]);
        }
        return assigned;
    }

    return { JsonException, escapeString, formatDoubleG17, formatDoubleShortest, serialize, parse, decodeString, deserialize };
});
