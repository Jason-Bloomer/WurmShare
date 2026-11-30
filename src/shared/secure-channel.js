/*
 * secure-channel.js - port of SecureChannelClient.vb
 * ===========================================================================
 * Same protocol, same bytes:
 *   channel_id = Hex( SHA-256(UTF8(password)) )
 *   auth_token = Hex( SHA-256(raw SHA-256 bytes) )
 *   aes_key    = raw SHA-256(UTF8(password))     (never leaves the process)
 *   data       = Base64( IV(16) || AES-256-CBC-PKCS7(UTF8(plaintext)) )
 *
 * Endpoints (no mod_rewrite): /channel_create.php, /channel_join.php,
 * /messages.php (POST + GET ?channel_id&auth_token&since_id).
 * Status-code handling and exception messages mirror the VB client so the
 * debug log shows the same lines.
 * ===========================================================================
 */
'use strict';
const crypto = require('crypto');

const PATH_CREATE = '/channel_create.php';
const PATH_JOIN = '/channel_join.php';
const PATH_MESSAGES = '/messages.php';

function netError(type, message) { const e = new Error(message); e.name = type; return e; }

const REASONS = {
    200: 'OK', 201: 'Created', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found',
    405: 'Method Not Allowed', 409: 'Conflict', 413: 'Request Entity Too Large', 429: 'Too Many Requests',
    500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
};

/** Convert.FromBase64String - strict (whitespace ignored, padding enforced). */
function fromBase64Strict(s) {
    const t = s.replace(/[ \t\r\n]/g, '');
    if (t.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(t)) {
        throw netError('FormatException', 'The input is not a valid Base-64 string as it contains a non-base 64 character, more than two padding characters, or an illegal character among the padding characters.');
    }
    return Buffer.from(t, 'base64');
}

class SecureChannelClient {
    /**
     * @param {string} serverBaseUrl
     * @param {{fetch: Function, timeoutSeconds?: number}} deps
     */
    constructor(serverBaseUrl, deps = {}) {
        const timeoutSeconds = deps.timeoutSeconds === undefined ? 30 : deps.timeoutSeconds;
        if (serverBaseUrl === null || serverBaseUrl === undefined || String(serverBaseUrl).trim() === '') {
            throw netError('ArgumentException', 'Server URL must not be empty.\r\nParameter name: serverBaseUrl');
        }
        if (timeoutSeconds < 1) throw netError('ArgumentOutOfRangeException', 'Specified argument was out of the range of valid values.\r\nParameter name: timeoutSeconds');
        this._baseUrl = String(serverBaseUrl).replace(/\/+$/, '');
        this._fetch = deps.fetch;
        this._timeoutMs = timeoutSeconds * 1000;
        this._channelId = '';
        this._authToken = '';
        this._aesKey = null;
        this._lastId = 0;
    }

    // ── Public API ──────────────────────────────────────────────────────────

    async createChannelAsync(password) {
        validatePassword(password);
        this._deriveKeys(password);
        const body = buildJson([['channel_id', this._channelId], ['auth_token', this._authToken]]);
        const resp = await this._postJson(PATH_CREATE, body);
        if (resp.status === 201) return true;
        if (resp.status === 409) return false;
        throw await badResponse(resp, 'CreateChannel');
    }

    async joinChannelAsync(password) {
        validatePassword(password);
        this._deriveKeys(password);
        const body = buildJson([['channel_id', this._channelId], ['auth_token', this._authToken]]);
        const resp = await this._postJson(PATH_JOIN, body);
        if (resp.status === 200) return true;
        if (resp.status === 401 || resp.status === 404) return false;
        throw await badResponse(resp, 'JoinChannel');
    }

    async postMessageAsync(text) {
        this._ensureJoined();
        if (text === null || text === undefined) throw netError('ArgumentNullException', 'Value cannot be null.\r\nParameter name: text');
        const body = buildJson([['channel_id', this._channelId], ['auth_token', this._authToken], ['data', this._encrypt(text)]]);
        const resp = await this._postJson(PATH_MESSAGES, body);
        if (resp.status === 201) return true;
        throw await badResponse(resp, 'PostMessage');
    }

    /** Decrypted message texts (the original API). */
    async getMessagesAsync() {
        return (await this.getMessagesDetailedAsync()).messages.map(m => m.text);
    }

    /**
     * Same request, with the extras the presence logic needs:
     *   messages:   [{ text, createdAt }]  createdAt = server UTC time in ms (null if absent)
     *   serverTime: server's UTC clock in ms when it answered (null on servers before v2)
     *   pageCount:  raw number of rows the server returned (a full page means "more waiting")
     */
    async getMessagesDetailedAsync() {
        this._ensureJoined();
        const url = `${this._baseUrl}${PATH_MESSAGES}?channel_id=${encodeURIComponent(this._channelId)}` +
            `&auth_token=${encodeURIComponent(this._authToken)}&since_id=${this._lastId}`;
        const resp = await this._send(url, { method: 'GET', headers: { Accept: 'application/json' } });
        if (resp.status === 401 || resp.status === 404) {
            throw netError('UnauthorizedAccessException', 'Channel credentials rejected. Verify the password and channel existence.');
        }
        if (resp.status < 200 || resp.status > 299) {
            throw netError('HttpRequestException', `Response status code does not indicate success: ${resp.status} (${resp.statusText || REASONS[resp.status] || ''}).`);
        }
        return this._parseMessagesResponse(await resp.text());
    }
    static get PAGE_SIZE() { return 200; }

    resetMessageCursor() { this._lastId = 0; }
    get channelId() { return this._channelId; }
    get isJoined() { return this._channelId !== ''; }

    dispose() {
        if (this._aesKey) { this._aesKey.fill(0); this._aesKey = null; }
    }

    // ── Cryptography ────────────────────────────────────────────────────────

    _deriveKeys(password) {
        const hash1 = crypto.createHash('sha256').update(Buffer.from(password, 'utf8')).digest();
        const hash2 = crypto.createHash('sha256').update(hash1).digest();
        this._channelId = hash1.toString('hex');
        this._authToken = hash2.toString('hex');
        if (this._aesKey) this._aesKey.fill(0);
        this._aesKey = Buffer.from(hash1);
    }

    _encrypt(plaintext) {
        const iv = crypto.randomBytes(16);
        const c = crypto.createCipheriv('aes-256-cbc', this._aesKey, iv);
        const ct = Buffer.concat([c.update(Buffer.from(plaintext, 'utf8')), c.final()]);
        return Buffer.concat([iv, ct]).toString('base64');
    }

    _decrypt(ciphertext) {
        const data = fromBase64Strict(ciphertext);
        if (data.length < 17) throw netError('CryptographicException', 'Ciphertext too short.');
        const d = crypto.createDecipheriv('aes-256-cbc', this._aesKey, data.subarray(0, 16));
        const pt = Buffer.concat([d.update(data.subarray(16)), d.final()]);
        return new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(pt);
    }

    // ── JSON helpers ────────────────────────────────────────────────────────

    _parseMessagesResponse(json) {
        const DotNetJson = require('./dotnet-json');
        const results = [];
        const out = { messages: results, serverTime: null, pageCount: 0 };
        let root;
        try { root = DotNetJson.parse(json); }
        catch (e) {
            const err = netError('InvalidOperationException', 'Failed to parse server response.');
            err.inner = e; throw err;
        }
        const prop = (obj, name) => {
            // JsonElement.TryGetProperty is case-sensitive and scans from the end (last duplicate wins).
            if (obj.t !== 'obj') throw netError('InvalidOperationException', `The requested operation requires an element of type 'Object', but the target element has type '${kindName(obj)}'.`);
            for (let j = obj.entries.length - 1; j >= 0; j--) if (DotNetJson.decodeString(obj.entries[j][0]) === name) return obj.entries[j][1];
            return undefined;
        };
        const lastIdEl = prop(root, 'last_id');
        if (lastIdEl !== undefined) {
            if (lastIdEl.t !== 'num') throw netError('InvalidOperationException', `The requested operation requires an element of type 'Number', but the target element has type '${kindName(lastIdEl)}'.`);
            if (!/^-?\d+$/.test(lastIdEl.raw)) throw netError('FormatException', 'One of the identified items was in an invalid format.');
            const serverLastId = Number(lastIdEl.raw);
            if (serverLastId > this._lastId) this._lastId = serverLastId;
        }
        const st = prop(root, 'server_time');
        if (st !== undefined && st.t === 'str') out.serverTime = parseServerTime(DotNetJson.decodeString(st.raw));
        const messagesEl = prop(root, 'messages');
        if (messagesEl === undefined) return out;
        if (messagesEl.t !== 'arr') throw netError('InvalidOperationException', `The requested operation requires an element of type 'Array', but the target element has type '${kindName(messagesEl)}'.`);
        out.pageCount = messagesEl.items.length;
        for (const msg of messagesEl.items) {
            const dataEl = prop(msg, 'data');
            const ca = msg.t === 'obj' ? prop(msg, 'created_at') : undefined;
            const createdAt = (ca !== undefined && ca.t === 'str') ? parseServerTime(DotNetJson.decodeString(ca.raw)) : null;
            if (dataEl === undefined) continue;
            let encrypted;
            if (dataEl.t === 'null') encrypted = null;
            else if (dataEl.t === 'str') encrypted = DotNetJson.decodeString(dataEl.raw);
            else throw netError('InvalidOperationException', `The requested operation requires an element of type 'String', but the target element has type '${kindName(dataEl)}'.`);
            if (encrypted) {
                try { results.push({ text: this._decrypt(encrypted), createdAt }); }
                catch (_) { /* Skip messages that cannot be decrypted */ }
            }
        }
        return out;
    }

    // ── HTTP ────────────────────────────────────────────────────────────────

    async _postJson(path, json) {
        return this._send(this._baseUrl + path, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
            body: Buffer.from(json, 'utf8'),
        });
    }

    async _send(url, init) {
        let parsed;
        try { parsed = new URL(url); } catch (_) { parsed = null; }
        if (!parsed || !/^https?:$/.test(parsed.protocol)) {
            throw netError('InvalidOperationException', 'An invalid request URI was provided. The request URI must either be an absolute URI or BaseAddress must be set.');
        }
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), this._timeoutMs);
        try {
            return await this._fetch(url, Object.assign({}, init, { signal: ac.signal, redirect: 'follow' }));
        } catch (e) {
            if (ac.signal.aborted) throw netError('TaskCanceledException', 'A task was canceled.');
            throw netError('HttpRequestException', 'An error occurred while sending the request.');
        } finally {
            clearTimeout(timer);
        }
    }

    _ensureJoined() {
        if (this._channelId === '') throw netError('InvalidOperationException', 'No channel active. Call CreateChannel or JoinChannel first.');
    }
}

/** "YYYY-MM-DD HH:MM:SS" (server UTC) -> epoch ms, or null. */
function parseServerTime(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s || '');
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

function kindName(tok) {
    return ({ obj: 'Object', arr: 'Array', str: 'String', num: 'Number', bool: tok.v ? 'True' : 'False', null: 'Null' })[tok.t];
}

async function badResponse(resp, ctx) {
    let body = '';
    try { body = await resp.text(); } catch (_) { /* ignore */ }
    return netError('HttpRequestException', `[SecureChannel] ${ctx} failed - HTTP ${resp.status}: ${body}`);
}

function validatePassword(password) {
    if (password === null || password === undefined) throw netError('ArgumentNullException', 'Value cannot be null.\r\nParameter name: password');
    if (password.length === 0) throw netError('ArgumentException', 'Password must not be empty.');
}

/** SecureChannelClient.BuildJson / JsonEscape (hand-rolled, NOT System.Text.Json). */
function buildJson(pairs) {
    return '{' + pairs.map(([k, v]) => '"' + jsonEscape(k) + '":"' + jsonEscape(v) + '"').join(',') + '}';
}
function jsonEscape(s) {
    let out = '';
    for (const c of s) {
        const code = c.charCodeAt(0);
        if (c === '\\') out += '\\\\';
        else if (c === '"') out += '\\"';
        else if (code === 8) out += '\\b';
        else if (code === 9) out += '\\t';
        else if (code === 10) out += '\\n';
        else if (code === 12) out += '\\f';
        else if (code === 13) out += '\\r';
        else if (code < 32) out += '\\u' + code.toString(16).padStart(4, '0');
        else out += c;
    }
    return out;
}

module.exports = { SecureChannelClient, buildJson, fromBase64Strict, parseServerTime };
