// End-to-end party presence through a real server: node test/presence-server.js <vbharness.dll> <serverUrl>
'use strict';
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { WurmShareOverlay } = require('../src/main/overlay');
const { SecureChannelClient } = require('../src/shared/secure-channel');
const { augmentLayout } = require('../src/shared/layout-augment');
const layout = augmentLayout(require('../src/renderer/layout.json'));
const [dll, server] = process.argv.slice(2);
const pw = 'presence-' + Date.now();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function client(name) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pres-'));
    const o = new WurmShareOverlay({
        fetch, webRequestGetString: async () => '"1.1.0"', formOrigin: () => ({ x: 0, y: 0 }),
        virtualScreenSize: () => ({ width: 1920, height: 1080 }), primaryScreenBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
        captureRegions: async () => ({}), userName: name, settingsFile: path.join(d, 'UserSettings.ini'), iniCodePage: 1252, pathSep: '/',
        defaultGamePaths: { standalone: '/x/', steam: '/y/' }, controlChanged: () => {}, captureSurfaceChanged: () => {},
        partyInvalidated: () => {}, unhandledException: (e) => { throw e; }, selfUpdate: () => {}, openExternal: () => {}, exit: () => {},
    }, layout);
    o.WurmShare_Load(); o._cooldownTimer.Stop();
    o.NetworkClient = new SecureChannelClient(server, { fetch });
    return o;
}
const names = (o) => o._partyGrid.Panels.map(p => p.Data.PlayerName).join(', ');
const tickAll = async (...os) => { for (const o of os) await o.NetworkTimer_Tick(); };

(async () => {
    const A = client('Alice'), B = client('Bob');
    assert(await A.NetworkClient.createChannelAsync(pw));
    assert(await B.NetworkClient.joinChannelAsync(pw));
    await tickAll(A, B); await sleep(500); await tickAll(A, B);
    console.log('1. Alice sees:', names(A), '| Bob sees:', names(B));
    assert.strictEqual(names(A), 'Alice, Bob');

    // The original VB client posts once then exits without saying anything (like a crash or old client)
    await new Promise(r => spawn('dotnet', [dll, 'client', server, pw, 'VbUser', '1', 'join']).on('close', r));
    await tickAll(A, B);
    console.log('2. VB client appeared:', names(A));
    assert.strictEqual(names(A), 'Alice, Bob, VbUser');

    // Bob clicks Leave -> gone from Alice's view on her next poll, and Bob's own view is cleared
    B.btnLeave_Click(); await sleep(700);
    await tickAll(A);
    console.log('3. after Bob left:', names(A), '| Bob now sees:', names(B));
    assert.strictEqual(names(A), 'Alice, VbUser');
    assert.strictEqual(names(B), 'Bob');

    // VbUser went silent: Alice keeps polling normally; after 15 s it is removed
    const t0 = Date.now();
    while (names(A).includes('VbUser') && Date.now() - t0 < 25000) { await sleep(3000); await tickAll(A); }
    console.log(`4. silent VB client removed after ~${Math.round((Date.now() - t0) / 1000)} s of polling:`, names(A));
    assert.strictEqual(names(A), 'Alice');

    // A newcomer joins a channel with history (Bob, VbUser, lots of Alice updates): sees only who is here now
    const D = client('Dana');
    assert(await D.NetworkClient.joinChannelAsync(pw));
    await tickAll(D);
    console.log('5. newcomer Dana sees on her first poll:', names(D));
    assert.strictEqual(names(D), 'Dana, Alice');

    // Closing the app sends a leave notice too
    await A.Button7_Click(); await sleep(300); await tickAll(D);
    console.log('6. Alice closed the app; Dana sees:', names(D));
    assert.strictEqual(names(D), 'Dana');
    console.log('PRESENCE END-TO-END PASSED');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
