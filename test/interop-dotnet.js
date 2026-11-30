// Differential test: JS port vs the ORIGINAL PartyMemberData.vb compiled on .NET.
// Usage: node test/interop-dotnet.js <path-to-vbharness.dll>
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const PMD = require('../src/shared/party-member-data');
const J = require('../src/shared/dotnet-json');
const dll = process.argv[2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'interop-'));
const run = (mode, lines) => {
  const f = path.join(tmp, mode + '.txt'); fs.writeFileSync(f, lines.join('\n'));
  return execFileSync('dotnet', [dll, mode, f], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter((l, i, a) => i < a.length - 1);
};
const bitsHex = (d) => { const b = Buffer.alloc(8); b.writeDoubleLE(d); return b.readBigInt64LE().toString(16).replace('-', '-'); };
const toHexBits = (d) => { const b = Buffer.alloc(8); b.writeDoubleLE(d); return b.readBigUInt64LE().toString(16); };
let rnd = 12345; const R = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;

// 1) G17 formatting of doubles ----------------------------------------------
const doubles = [0, -0, 1, 0.5, 0.85, 0.685, 1 / 3, 2 / 3, 0.1, 0.2, 0.3, 1e-5, 9.99e-6, 1.5e-5, 1e-4, 123456789012345678, 1e16, 1e17, 5e-324, 1.7976931348623157e308, -0.25];
for (let i = 1; i < 2000; i++) doubles.push(i / 1999, Math.floor(R() * 4000) / Math.floor(1 + R() * 4000), R(), R() * 1e-3, -R());
const g17 = run('g17', doubles.map(toHexBits));
let bad = 0;
// Exact decimal expansion of a double (BigInt) - to recognise exact ties at the 17th digit.
function exactDecimalDigits(d) {
  const b = Buffer.alloc(8); b.writeDoubleLE(Math.abs(d)); const bits = b.readBigUInt64LE();
  const exp = Number((bits >> 52n) & 0x7FFn); let mant = bits & ((1n << 52n) - 1n);
  let e2; if (exp === 0) e2 = -1074; else { mant |= (1n << 52n); e2 = exp - 1075; }
  if (mant === 0n) return '0';
  let s; if (e2 >= 0) s = (mant << BigInt(e2)).toString(); else s = (mant * 5n ** BigInt(-e2)).toString();
  return s.replace(/^0+/, '').replace(/0+$/, '');
}
let ties = 0;
doubles.forEach((d, i) => {
  // .NET Core prints -0 as "-0"; the .NET Framework client prints "0" - our emulation targets Framework
  const want = Object.is(d, -0) ? '0' : g17[i];
  const got = J.formatDoubleG17(d);
  if (got === want) return;
  const ex = exactDecimalDigits(d);
  if (ex.length === 18 && ex.endsWith('5')) { ties++; return; }   // exact tie: .NET 8 rounds to even, CRT/JS round up
  if (bad++ < 5) console.log('G17 MISMATCH', d, got, g17[i]);
});
console.log(`G17: ${doubles.length - bad - ties}/${doubles.length} identical, ${ties} exact-tie cases (half-up vs .NET 8 half-even), ${bad} real mismatches`);
assert.strictEqual(bad, 0);
// Can WurmShare itself ever emit an exact tie? Bar readings are k/w (w = capture width in px).
let wsTies = 0;
for (let w = 1; w <= 4096; w++) for (let k = 0; k <= w; k++) { const ex = exactDecimalDigits(k / w); if (ex.length === 18 && ex.endsWith('5')) wsTies++; }
for (const d of [1 / 3, 0.685, 0.85]) { const ex = exactDecimalDigits(d); if (ex.length === 18 && ex.endsWith('5')) wsTies++; }
console.log(`Exact-tie values among every possible bar reading k/w (w<=4096): ${wsTies}`);

// 2) Full ToJson() bytes for random states ------------------------------------
const names = ['Felinas', 'EpicPhail', 'Ünïcødé', 'Quote"d', 'Back\\slash', 'a<b>&\'+`', 'tab\there', 'nl\nx', '日本語', '😀 emoji', '\u007f del', 'ctrl\u0001', 'é', ' spaced ', ''];
const states = [];
for (let i = 0; i < 600; i++) {
  const d = new PMD();
  d.PlayerName = names[i % names.length] + (i > 20 ? String(i) : '');
  d.IsInCombat = R() < 0.5; d.IsStunned = R() < 0.3; d.IsEncumbered = R() < 0.2;
  d.HealthPercent = Math.floor(R() * 300) / 299; d.StaminaPercent = R(); d.WaterPercent = Math.floor(R() * 97) / 96;
  d.FoodPercent = i % 7 === 0 ? 1 : R(); d.FavorPercent = i % 5 === 0 ? 0 : R(); d.FavorEnabled = R() < 0.5;
  d.SelectedNumpadKey = Math.floor(R() * 10); d.CombatStance = Math.floor(R() * 4); d.ShelterDirection = Math.floor(R() * 5);
  d.CooldownActive = R() < 0.5; d.CooldownTotalMs = 20000; d.CooldownRemainingMs = Math.floor(R() * 20000);
  d.ActionLabel = i % 3 ? 'Action' : names[(i + 3) % names.length];
  states.push(d);
}
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const line = (d) => [b64(d.PlayerName), +d.IsInCombat, +d.IsStunned, +d.IsEncumbered, toHexBits(d.HealthPercent), toHexBits(d.StaminaPercent),
  toHexBits(d.WaterPercent), toHexBits(d.FoodPercent), toHexBits(d.FavorPercent), +d.FavorEnabled, d.SelectedNumpadKey, d.CombatStance,
  d.ShelterDirection, +d.CooldownActive, d.CooldownTotalMs, d.CooldownRemainingMs, b64(d.ActionLabel)].join('|');
const net = run('state', states.map(line));
bad = 0;
states.forEach((d, i) => {
  // .NET 8 writes shortest round-trip doubles; .NET Framework writes G17. Compare structure with
  // the 'shortest' writer here (G17 itself is verified separately above).
  const js = J.serialize(d, PMD.SCHEMA, { doubleFormat: 'shortest' });
  if (js !== net[i]) { if (bad++ < 5) console.log('JSON MISMATCH\n js:', js, '\nnet:', net[i]); }
});
console.log(`ToJson: ${states.length - bad}/${states.length} byte-identical (escaping, order, ints, bools)`); assert.strictEqual(bad, 0);

// 3) TryFromJson acceptance/rejection + resulting values ----------------------
const base = states[3].toJson();
const cands = [
  base, ' \t\n' + base, base + '  ', base + 'x', base.replace('{', '{,'), '{}', 'null', '[]', '"str"', '', 'hello chat', '{"PlayerName":null}',
  '{"playername":"lower","healthpercent":0.5}', '{"PLAYERNAME":"UP","HealthPercent":2.5,"StaminaPercent":-1}',
  '{"PlayerName":"x","CombatStance":1.0}', '{"PlayerName":"x","CombatStance":1e2}', '{"PlayerName":"x","CombatStance":2147483648}',
  '{"PlayerName":"x","CombatStance":-2147483648}', '{"PlayerName":"x","CombatStance":99}', '{"PlayerName":"x","ShelterDirection":-5}',
  '{"PlayerName":"x","IsInCombat":1}', '{"PlayerName":"x","IsInCombat":null}', '{"PlayerName":"x","IsInCombat":"true"}',
  '{"PlayerName":"x","HealthPercent":"0.5"}', '{"PlayerName":"x","HealthPercent":1e400}', '{"PlayerName":"x","HealthPercent":-0}',
  '{"PlayerName":"x","HealthPercent":0.1e-2}', '{"PlayerName":"x","HealthPercent":01}', '{"PlayerName":"x",}', '{"PlayerName":"x" /*c*/}',
  '{"PlayerName":"x","NumpadValues":[1,2,3]}', '{"PlayerName":"x","NumpadValues":[1,2,3,4,5,6,7,8,9,10,11]}', '{"PlayerName":"x","NumpadValues":null}',
  '{"PlayerName":"x","NumpadValues":[1,null]}', '{"PlayerName":"x","NumpadValues":[1.5]}', '{"PlayerName":"x","NumpadValues":{}}',
  '{"PlayerName":"x","Unknown":{"a":[1,2,{"b":null}]},"More":true}', '{"PlayerName":"first","PlayerName":"second"}',
  '{"PlayerName":"x","playername":"y"}', '{"PlayerName":"\\ud800"}', '{"PlayerName":"\\ud83d\\ude00"}', '{"PlayerName":"\\u0041\\/\\b"}',
  '{"PlayerName":"x","Junk":"\\ud800"}', '{"PlayerName":123}', '{"PlayerName":"x","ActionLabel":null}', '{"PlayerName":"","ActionLabel":""}',
  '{"PlayerName":"x","CooldownRemainingMs":-50,"CooldownTotalMs":-1}', '{"PlayerName":"x"} ', ' {"PlayerName":"nbsp"}',
  '﻿{"PlayerName":"bom"}', '{"PlayerName":"x","FavorPercent":NaN}', '{"PlayerName":"x","FavorPercent":Infinity}', '{"PlayerName":"raw\u0001ctl"}',
  '{"PlayerName":"x","Deep":' + '['.repeat(70) + ']'.repeat(70) + '}', '{"PlayerName":"x","Deep":' + '['.repeat(62) + ']'.repeat(62) + '}',
  '{"PlayerName":"x","HealthPercent":1.0000000000000002}', '{"PlayerName":"x","SelectedNumpadKey":-0}', "{'PlayerName':'single'}",
];
for (let i = 0; i < 40; i++) cands.push(states[50 + i].toJson());
const parsed = run('parse', cands.map(b64));
bad = 0;
cands.forEach((s, i) => {
  const d = PMD.tryFromJson(s);
  const js = d === null ? 'NULL' : J.serialize(d, PMD.SCHEMA, { doubleFormat: 'shortest' });
  // 1e400: .NET 8's double parser returns +Infinity (accepted, clamped to 1); .NET Framework's
  // double.TryParse fails on overflow (rejected). The port follows .NET Framework 4.8.
  if (s.includes('1e400') && js === 'NULL') { console.log('  (1e400 overflow: Framework semantics - rejected; .NET 8 accepts)'); return; }
  if (js !== parsed[i]) { bad++; console.log('PARSE MISMATCH for', JSON.stringify(s).slice(0, 120), '\n js:', js, '\nnet:', parsed[i]); }
});
console.log(`TryFromJson: ${cands.length - bad}/${cands.length} identical accept/reject + values`); assert.strictEqual(bad, 0);
console.log('ALL INTEROP CHECKS PASSED');
