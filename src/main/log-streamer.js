/*
 * log-streamer.js - port of EvtLogStreamer / CbtLogStreamer (Form1.vb)
 *
 * Semantics preserved exactly:
 *   - if the file does not exist: do nothing
 *   - first time (offset 0) with a non-empty file: jump to the end, emit nothing
 *   - afterwards: read from the stored offset to EOF (UTF-8, StreamReader
 *     ReadLine rules: \r, \n or \r\n end a line; a trailing partial line is
 *     returned too), emit non-empty lines, store the end position
 *   - if the file shrinks below the stored offset nothing is read again
 *     (FileStream opened with FileShare.ReadWrite - the game keeps writing)
 */
'use strict';
const fs = require('fs');

class LogStreamer {
    constructor() { this.lastOffset = 0; }

    /** @param {string} file  @param {(line:string)=>void} onLine */
    stream(file, onLine) {
        let exists = false;
        try { exists = fs.statSync(file).isFile(); } catch (_) { exists = false; }
        if (!exists) return;
        let fd;
        try { fd = fs.openSync(file, 'r'); } catch (_) { return; }
        try {
            const length = fs.fstatSync(fd).size;
            if (this.lastOffset < length) {
                if (this.lastOffset === 0) {
                    this.lastOffset = length;
                } else {
                    const chunks = [];
                    let pos = this.lastOffset;
                    const buf = Buffer.allocUnsafe(64 * 1024);
                    for (;;) {
                        const n = fs.readSync(fd, buf, 0, buf.length, pos);
                        if (n <= 0) break;
                        chunks.push(Buffer.from(buf.subarray(0, n)));
                        pos += n;
                    }
                    let bytes = Buffer.concat(chunks);
                    // StreamReader(detectEncodingFromByteOrderMarks:=True) - a BOM at the read
                    // position would be consumed rather than emitted.
                    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) bytes = bytes.subarray(3);
                    const text = new TextDecoder('utf-8').decode(bytes);
                    for (const line of splitReadLine(text)) {
                        if (line.length !== 0) onLine(line);
                    }
                    this.lastOffset = pos;
                }
            }
        } finally {
            fs.closeSync(fd);
        }
    }
}

/** StreamReader.ReadLine loop until Peek() = -1 */
function splitReadLine(text) {
    const lines = [];
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '\r' || c === '\n') {
            lines.push(text.slice(start, i));
            if (c === '\r' && text[i + 1] === '\n') i++;
            start = i + 1;
        }
    }
    if (start < text.length) lines.push(text.slice(start));
    return lines;
}

module.exports = { LogStreamer, splitReadLine };
