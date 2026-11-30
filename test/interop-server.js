// End-to-end: original VB SecureChannelClient (.NET) <-> JS port, through the original PHP server.
// Usage: node test/interop-server.js <vbharness.dll> <serverUrl>
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const { SecureChannelClient } = require('../src/shared/secure-channel');
const PMD = require('../src/shared/party-member-data');
const [dll, server] = process.argv.slice(2);
const password = 'interop-' + Date.now();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const net = spawn('dotnet', [dll, 'client', server, password, 'DotNetUser', '9', 'create']);
  let out = ''; net.stdout.on('data', d => out += d); net.stderr.on('data', d => process.stderr.write(d));
  await sleep(2500);                                       // let .NET create the channel and post
  const js = new SecureChannelClient(server, { fetch });
  assert.strictEqual(await js.createChannelAsync(password), false, 'second create must report "already exists"');
  assert.strictEqual(await js.joinChannelAsync('wrong-' + password), false, 'wrong password must fail');
  assert.strictEqual(await js.joinChannelAsync(password), true, 'join');
  const me = new PMD();
  me.PlayerName = 'ElectronUser'; me.HealthPercent = 0.42; me.StaminaPercent = 0.4; me.WaterPercent = 1 / 7;
  me.IsInCombat = true; me.ShelterDirection = 3; me.FavorEnabled = true; me.FavorPercent = 0.25;
  await js.postMessageAsync(me.toJson());
  await js.postMessageAsync('plain chat line from electron');
  const got = [];
  for (let i = 0; i < 6; i++) { got.push(...await js.getMessagesAsync()); await sleep(500); }
  await new Promise(r => net.on('close', r));
  console.log(out.trim());
  const sentByNet = out.split('\n').find(l => l.startsWith('SENT ')).slice(5);
  const fromNet = got.map(m => PMD.tryFromJson(m)).filter(Boolean).find(d => d.PlayerName === 'DotNetUser');
  assert(fromNet, 'JS received and decoded the .NET message');
  // Byte-level: re-serialising what we decoded must equal what .NET sent (modulo .NET 8's shortest doubles)
  const J = require('../src/shared/dotnet-json');
  assert.strictEqual(J.serialize(fromNet, PMD.SCHEMA, { doubleFormat: 'shortest' }), sentByNet);
  console.log('JS decoded .NET message:', JSON.stringify({ H: fromNet.HealthPercent, S: fromNet.StaminaPercent, CD: fromNet.CooldownRemainingMs, Numpad: fromNet.SelectedNumpadKey }));
  const recvLines = out.split('\n').filter(l => l.startsWith('RECV '));
  const netGotJs = recvLines.map(l => l.slice(5)).find(l => l.includes('"ElectronUser"'));
  assert(netGotJs, '.NET received and decoded the Electron message');
  const back = PMD.tryFromJson(netGotJs);
  assert.strictEqual(back.HealthPercent, 0.42); assert.strictEqual(back.WaterPercent, 1 / 7); assert.strictEqual(back.ShelterDirection, 3);
  assert(recvLines.some(l => l === 'RECV RAW plain chat line from electron'), '.NET saw the chat line as raw text');
  console.log('END-TO-END INTEROP PASSED (create/409, wrong password/401, join, post, poll, decrypt both ways, chat passthrough)');
})().catch(e => { console.error(e); process.exit(1); });
