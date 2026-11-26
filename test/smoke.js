// Offline checks: parsers and the HTTP server with bundled data.
'use strict';
const assert = require('assert');
const { compactQuotes, parseAM } = require('../src/sources');
const q = compactQuotes({ providers: [
  { alias: 'wise', name: 'Wise', type: 'moneyTransferProvider', quotes: [{ fee: 43.77, rate: 395.523, sourceCountry: null, targetCountry: null, dateCollected: '2026-11-26T19:55:39Z' }] },
  { alias: 'instarem', name: 'Instarem', type: 'moneyTransferProvider', quotes: [
    { fee: 0, rate: 1.0890503646, sourceCountry: 'AT', targetCountry: 'US', dateCollected: '2026-11-26T18:37:44Z' },
    { fee: 0, rate: 1.0890503646, sourceCountry: 'DE', targetCountry: 'US', dateCollected: '2026-11-26T18:27:38Z' }] },
  { alias: 'bnp', name: 'BNP Paribas', type: 'bank', quotes: [{ fee: 0, rate: 384.58, sourceCountry: 'FR', targetCountry: null, dateCollected: '2026-11-26T19:10:16Z' }] }] });
assert.deepStrictEqual(q[0], ['wise', 'Wise', 'm', 43.77, 395.523, '-', '-', '2026-11-26']);
assert.deepStrictEqual(q[1].slice(5), ['AT,DE', 'US', '2026-11-26']);
assert.strictEqual(q[2][2], 'b');
const am = parseAM('| Bank | Buy | Sell |\n|---|---|---|\n| Ameriabank | 357.50 | 362.50 |\n| ACBA Bank | 357.50 | 362.00 |\n| Broken | x | y |', 360);
assert.strictEqual(am.length, 2); assert.deepStrictEqual(am[0], ['Ameriabank', 'USD', 357.5, 362.5]);

process.env.PORT = 0;
const http = require('http');
const { spawn } = require('child_process');
const srv = spawn(process.execPath, [require('path').join(__dirname, '..', 'server.js')], { env: Object.assign({}, process.env, { PORT: '3917', CACHE_DIR: require('os').tmpdir() + '/rateway-test-cache' }) });
const get = p => new Promise((res, rej) => http.get('http://127.0.0.1:3917' + p, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res({ code: r.statusCode, body: b })); }).on('error', rej));
setTimeout(async () => {
  try {
    const page = await get('/'); assert.strictEqual(page.code, 200); assert.ok(page.body.includes('<title>Rateway</title>'));
    const d = JSON.parse((await get('/api/data')).body);
    assert.strictEqual(d.rates.rates.EUR, 1); assert.ok(Object.keys(d.quotes.p).length > 40); assert.ok(d.official.ecb); assert.ok(d.places.c.AM);
    assert.strictEqual((await get('/nope')).code, 404);
    console.log('smoke ok');
  } catch (e) { console.error(e); process.exitCode = 1; } finally { srv.kill(); }
}, 800);
