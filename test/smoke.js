// Offline checks: parsers and the HTTP server with bundled data.
'use strict';
const assert = require('assert');
const { compactQuotes, parseAM, parseKZ, parseRU } = require('../src/sources');
const q = compactQuotes({ providers: [
  { alias: 'wise', name: 'Wise', type: 'moneyTransferProvider', quotes: [{ fee: 43.77, rate: 395.523, sourceCountry: null, targetCountry: null, dateCollected: '2026-11-26T19:55:39Z' }] },
  { alias: 'instarem', name: 'Instarem', type: 'moneyTransferProvider', quotes: [
    { fee: 0, rate: 1.0890503646, sourceCountry: 'AT', targetCountry: 'US', dateCollected: '2026-11-26T18:37:44Z' },
    { fee: 0, rate: 1.0890503646, sourceCountry: 'DE', targetCountry: 'US', dateCollected: '2026-11-26T18:27:38Z' }] },
  { alias: 'bnp', name: 'BNP Paribas', type: 'bank', quotes: [{ fee: 0, rate: 384.58, sourceCountry: 'FR', targetCountry: null, dateCollected: '2026-11-26T19:10:16Z' }] }] });
assert.deepStrictEqual(q[0], ['wise', 'Wise', 'm', 43.77, 395.523, '-', '-', '2026-11-26']);
assert.deepStrictEqual(q[1].slice(5), ['AT,DE', 'US', '2026-11-26']);
assert.strictEqual(q[2][2], 'b');
const R = { EUR: 1, USD: 1.05, AMD: 378, KZT: 480, RUB: 86 };
const am = parseAM([
  '## ![](x) USD / ![](y) AMD exchange rates 27 Nov 2026', '',
  '| Bank | Selling | Buying | Spread | Last updated |  |', '| --- | --- | --- | --- | --- | --- |',
  '| [![](l) **Central Bank of Armenia**Official](u) | 360.28 official | 2026-11-26 | [View](u) |  |  |',
  '| [![](l) **Ameriabank**Ameriabank](u) | 362.50 | 357.50 | 1.39% | 26 Nov 2026, 23:52 (read) | [View](u) |',
  '| [![](l) **ACBA Bank**ACBA](u) | 362.00 | 357.50 | 1.25% | 27 Nov 2026 | [View](u) |',
  '| [![](l) **Broken**](u) | x | y |', '## Other section', '| [![](l) **Ignored Bank**](u) | 1 | 1 |'].join('\n'), R);
assert.deepStrictEqual(am, [['ACBA Bank', 'USD', 357.5, 362], ['Ameriabank', 'USD', 357.5, 362.5]]);
const row = (n, b, s) => `<tr class="currency-row"><td class="currency-column">${n}</td><td class="currency-column">${b}</td><td class="currency-column">${s}</td><td>addr</td></tr>`;
const kz = parseKZ(`<div>Доллар США USD 457.5</div><div class="currency-table"><table>${row("<a href='x'>RBK Bank</a>", '457.05', '462.2')}${row('Fast exchange', '457', '457.7')}</table></div>`
  + `<div>Российский рубль RUB</div><div class="currency-table"><table>${row('YES №1', '5.3', '5.6')}${row('Bad', '9', '9.5')}</table></div>`, R);
assert.deepStrictEqual(kz.map(r => r[0] + r[1]), ['Fast exchangeUSD', 'RBK BankUSD', 'YES №1RUB']);
const nd = { props: { pageProps: { initialState: { query: { queries: [{ queryKey: ['bank-rates', 'v2', { toCurrency: 'USD' }], state: { data: [
  { organization: { name: { short: 'Альфа-Банк' } }, branches: [{ rates: [{ buy: 81.7, sell: 84.2, quoteCurrency: 'USD' }] }, { rates: [{ buy: 81.9, sell: 84.5, quoteCurrency: 'USD' }] }] }] } }] } } } } };
const ru = parseRU(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nd)}</script>`, R);
assert.deepStrictEqual(ru, [['Альфа-Банк', 'USD', 81.9, 84.2]]);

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
