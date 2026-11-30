/*
 * ini.js - emulation of kernel32 GetPrivateProfileString / WritePrivateProfileString
 * as used by WurmShare's UserSettings.ini, so the Electron app reads and writes
 * the very same file format (and can share a file with the original .exe).
 *
 *   - sections and keys match case-insensitively; first occurrence wins
 *   - whitespace around keys/values is trimmed; one pair of surrounding
 *     quotes ('...' or "...") is stripped from values on read
 *   - read buffer is 500 chars (values truncated to 499) exactly like the VB code
 *   - writes replace the existing line or append to the section / file, CRLF
 *   - files with a UTF-16LE BOM are read and written as UTF-16LE; otherwise the
 *     file is "ANSI" (Windows: system code page, default 1252; elsewhere UTF-8)
 */
'use strict';
const fs = require('fs');

const BUFFER_CHARS = 500;

function makeCodec(codePage) {
    if (!codePage || codePage === 65001) {
        return { decode: b => new TextDecoder('utf-8').decode(b), encode: s => Buffer.from(s, 'utf8') };
    }
    let label = 'windows-' + codePage;
    let dec;
    try { dec = new TextDecoder(label); } catch (_) { return makeCodec(1252); }
    // Single-byte code pages: build the reverse table from the decoder.
    const rev = new Map();
    for (let b = 0; b < 256; b++) {
        const ch = dec.decode(Uint8Array.of(b));
        if (ch !== '�' && !rev.has(ch)) rev.set(ch, b);
    }
    return {
        decode: b => dec.decode(b),
        encode: s => {
            const out = [];
            for (const ch of s) out.push(rev.has(ch) ? rev.get(ch) : 0x3F /* '?' best-fit fallback */);
            return Buffer.from(out);
        },
    };
}

class IniFile {
    constructor(opts = {}) {
        this.codec = makeCodec(opts.codePage);
    }

    _read(filename) {
        let buf;
        try { buf = fs.readFileSync(filename); } catch (_) { return null; }
        if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
            return { unicode: true, text: buf.subarray(2).toString('utf16le') };
        }
        let start = 0;
        if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) start = 3; // tolerated
        return { unicode: false, text: this.codec.decode(buf.subarray(start)), utf8Bom: start === 3 };
    }

    _write(filename, file, lines) {
        const text = lines.join('\r\n');
        if (file && file.unicode) fs.writeFileSync(filename, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(text, 'utf16le')]));
        else fs.writeFileSync(filename, this.codec.encode(text));
    }

    /** GetPrivateProfileString(section, key, default, buf(500), 500, filename) -> returned string */
    getPrivateProfileString(section, key, def, filename) {
        const file = this._read(filename);
        let result = def === null || def === undefined ? '' : String(def).trim();
        if (file) {
            const lines = file.text.split(/\r\n|\n|\r/);
            const sec = String(section).toUpperCase();
            const k = String(key).toUpperCase();
            let inSection = false, found = false, sectionSeen = false;
            for (const raw of lines) {
                const line = raw.trim();
                if (line.startsWith('[')) {
                    const end = line.indexOf(']');
                    const name = (end >= 0 ? line.slice(1, end) : line.slice(1)).trim().toUpperCase();
                    if (inSection) break;                       // first matching section only
                    inSection = name === sec && !sectionSeen;
                    if (inSection) sectionSeen = true;
                    continue;
                }
                if (!inSection) continue;
                const eq = line.indexOf('=');
                if (eq < 0) continue;
                if (line.slice(0, eq).trim().toUpperCase() === k) {
                    let v = line.slice(eq + 1).trim();
                    if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'"))) v = v.slice(1, -1);
                    result = v; found = true; break;
                }
            }
            if (!found && result === undefined) result = '';
        }
        if (result.length > BUFFER_CHARS - 1) result = result.slice(0, BUFFER_CHARS - 1);
        return result;
    }

    /** WritePrivateProfileString(section, key, value, filename) */
    writePrivateProfileString(section, key, value, filename) {
        const file = this._read(filename);
        const lines = file ? file.text.split(/\r\n|\n|\r/) : [];
        if (lines.length && lines[lines.length - 1] === '') lines.pop();
        const sec = String(section).toUpperCase();
        const k = String(key).toUpperCase();
        const newLine = `${key}=${value === null || value === undefined ? '' : value}`;
        let secStart = -1, secEnd = lines.length;
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t.startsWith('[')) {
                const end = t.indexOf(']');
                const name = (end >= 0 ? t.slice(1, end) : t.slice(1)).trim().toUpperCase();
                if (secStart >= 0) { secEnd = i; break; }
                if (name === sec) secStart = i;
            }
        }
        if (secStart < 0) {
            lines.push(`[${section}]`, newLine);
        } else {
            let replaced = false;
            let lastContent = secStart;
            for (let i = secStart + 1; i < secEnd; i++) {
                const t = lines[i].trim();
                if (t !== '') lastContent = i;
                const eq = t.indexOf('=');
                if (eq >= 0 && t.slice(0, eq).trim().toUpperCase() === k) { lines[i] = newLine; replaced = true; break; }
            }
            if (!replaced) lines.splice(lastContent + 1, 0, newLine);
        }
        lines.push('');
        this._write(filename, file, lines);
        return true;
    }
}

module.exports = { IniFile, makeCodec };
