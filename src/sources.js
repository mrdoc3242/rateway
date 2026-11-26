// Data sources for Rateway. Every refresher returns the new data set, or throws / returns null
// so the server keeps the previous one. All sanity checks compare against the previous data.
'use strict';

const UA = 'Rateway/1.0 (+currency comparison site)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchText(url, { timeout = 20000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': '*/*' }, signal: ctl.signal, redirect: 'follow' });
    if (!r.ok) { const e = new Error('HTTP ' + r.status + ' ' + url); e.status = r.status; throw e; }
    return await r.text();
  } finally { clearTimeout(t); }
}
const fetchJSON = async (url, o) => JSON.parse(await fetchText(url, o));
const sig = (v, n = 6) => Number(Number(v).toPrecision(n));
const today = () => new Date().toISOString().slice(0, 10);
const within = (a, b, pct) => !(b > 0) || (a > b * (1 - pct) && a < b * (1 + pct));

// ---------- market rates (EUR base) ----------
async function refreshRates(prev) {
  const d = await fetchJSON('https://open.er-api.com/v6/latest/EUR');
  const r = d && d.rates;
  if (!r || r.EUR !== 1 || Object.keys(r).length < 140) throw new Error('rates: bad payload');
  if (!(r.AMD > 250 && r.AMD < 700 && r.USD > 0.7 && r.USD < 1.6)) throw new Error('rates: sanity check failed');
  if (prev && prev.rates && !within(r.USD, prev.rates.USD, 0.2)) throw new Error('rates: USD jumped');
  const updatedAt = d.time_last_update_unix ? new Date(d.time_last_update_unix * 1000).toISOString() : new Date().toISOString();
  return { base: 'EUR', rates: r, updatedAt, checkedAt: new Date().toISOString(), source: 'ExchangeRate-API' };
}

// ---------- official central bank rates ----------
async function ecb() {
  const x = await fetchText('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml');
  const d = (x.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/) || [])[1];
  const r = {};
  for (const m of x.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) r[m[1]] = Number(m[2]);
  if (!d || !(r.USD > 0.7 && r.USD < 1.6)) throw new Error('ecb: bad payload');
  return { d, r };
}
async function cbr() {
  const j = await fetchJSON('https://www.cbr-xml-daily.ru/daily_json.js');
  const r = {};
  for (const [k, v] of Object.entries(j.Valute || {})) if (v && v.Nominal > 0 && v.Value > 0) r[k] = sig(v.Value / v.Nominal);
  if (!(r.EUR > 40 && r.EUR < 200)) throw new Error('cbr: bad payload');
  return { d: String(j.Date || '').slice(0, 10), r };
}
async function nbg() {
  const j = await fetchJSON('https://nbg.gov.ge/gw/api/ct/monetarypolicy/currencies/en/json');
  const o = Array.isArray(j) ? j[0] : j;
  const r = {};
  for (const c of (o && o.currencies) || []) if (c.quantity > 0 && c.rate > 0) r[c.code] = sig(c.rate / c.quantity);
  if (!(r.EUR > 1.5 && r.EUR < 5)) throw new Error('nbg: bad payload');
  return { d: String(o.date || '').slice(0, 10), r };
}
async function refreshOfficial(prev) {
  const out = Object.assign({}, prev || {});
  let ok = 0;
  for (const [k, f] of [['ecb', ecb], ['cbr', cbr], ['nbg', nbg]]) {
    try { out[k] = await f(); ok++; } catch (e) { console.warn('official', k, e.message); }
  }
  if (!ok) throw new Error('official: all sources failed');
  out.checkedAt = new Date().toISOString();
  return out;
}

// ---------- real provider quotes (Wise public comparison API) ----------
const PAIRS = {
  EUR: 'USD GBP CHF PLN RON CZK HUF SEK TRY AMD GEL RUB UAH KZT INR PKR PHP MXN BRL CNY NGN MAD EGP VND THB IDR CAD AUD JPY BDT',
  USD: 'EUR GBP MXN INR PHP PKR CNY NGN BRL COP AMD GEL KZT UAH TRY VND CAD JPY',
  GBP: 'EUR USD INR PKR PHP NGN PLN RON AMD TRY',
  CHF: 'EUR USD TRY AMD',
};
function compactQuotes(j) {
  // one entry per distinct (provider, fee, rate); source / target countries joined
  const map = new Map();
  for (const p of (j && j.providers) || []) {
    const type = p.type === 'bank' ? 'b' : 'm';
    for (const q of p.quotes || []) {
      if (typeof q.fee !== 'number' || !(q.rate > 0)) continue;
      const rate = sig(q.rate), key = [p.alias, q.fee, rate].join('|');
      let e = map.get(key);
      if (!e) { e = { a: p.alias, n: String(p.name || p.alias).slice(0, 40), t: type, fee: q.fee, rate, src: new Set(), tgt: new Set(), d: '' }; map.set(key, e); }
      e.src.add(q.sourceCountry || '-'); e.tgt.add(q.targetCountry || '-');
      const d = String(q.dateCollected || '').slice(0, 10); if (d > e.d) e.d = d;
    }
  }
  const join = s => (s.has('-') ? '-' : [...s].join(','));
  return [...map.values()].map(e => [e.a, e.n, e.t, e.fee, e.rate, join(e.src), join(e.tgt), e.d]);
}
async function refreshQuotes(prev) {
  const p = Object.assign({}, prev && prev.p);
  let fresh = 0;
  for (const [s, list] of Object.entries(PAIRS)) {
    for (const t of list.split(' ')) {
      const key = s + '>' + t;
      const url = `https://api.transferwise.com/v4/comparisons/?sourceCurrency=${s}&targetCurrency=${t}&sendAmount=1000`;
      let arr = null;
      for (let attempt = 0; attempt < 2 && !arr; attempt++) {
        try { arr = compactQuotes(await fetchJSON(url)); }
        catch (e) { if (e.status === 429 && attempt === 0) await sleep(30000); else break; }
      }
      await sleep(1500);   // the API rate-limits bursts
      if (!arr || !arr.length) continue;
      const w = arr.find(q => q[0] === 'wise'), pw = (p[key] || []).find(q => q[0] === 'wise');
      if (w && pw && !within(w[4], pw[4], 0.25)) continue;   // implausible jump: keep previous
      p[key] = arr; fresh++;
    }
  }
  if (!fresh) throw new Error('quotes: nothing refreshed');
  const cutoff = new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10);
  for (const k of Object.keys(p)) { p[k] = p[k].filter(q => q[7] >= cutoff); if (!p[k].length) delete p[k]; }
  return { updatedAt: new Date().toISOString(), source: 'Wise comparison (api.transferwise.com)', p };
}

// ---------- named banks / exchange offices ----------
const RAW_SOURCES = {
  am: 'https://allratestoday.com/bank-exchange-rate-api/am.md',
  kz: 'https://bank.kz/rates/almaty/',
  ru: 'https://www.sravni.ru/valjuty/moskva/',
};
const num = s => Number(String(s).replace(/\s/g, '').replace(',', '.'));
// Armenian banks from a Markdown table: | Bank | ... | buy | sell |  (USD rows, AMD per USD)
function parseAM(md, usdAmd) {
  const rows = [];
  for (const line of md.split('\n')) {
    if (!line.includes('|')) continue;
    const cells = line.split('|').map(c => c.trim()).filter(Boolean);
    if (cells.length < 3 || !/bank|банк/i.test(cells[0])) continue;
    const nums = cells.slice(1).map(num).filter(v => v > 0);
    if (nums.length < 2) continue;
    const [buy, sell] = nums.slice(-2);
    if (buy < sell && within(buy, usdAmd, 0.1) && within(sell, usdAmd, 0.1)) rows.push([cells[0].replace(/\*+/g, '').slice(0, 48), 'USD', buy, sell]);
  }
  return rows;
}
async function refreshPlaces(prev, store) {
  const out = JSON.parse(JSON.stringify(prev || { c: {} }));
  const R = store.rates && store.rates.rates;
  let ok = 0;
  try {
    const usdAmd = R ? R.AMD / R.USD : 360;
    const rows = parseAM(await fetchText(RAW_SOURCES.am), usdAmd);
    if (rows.length >= 3 && out.c.AM) { out.c.AM.rows = rows; out.c.AM.d = today(); ok++; }
    else console.warn('places AM: parsed', rows.length, 'rows');
  } catch (e) { console.warn('places AM', e.message); }
  // Almaty (bank.kz) and Moscow (sravni.ru): parsers to be added once their page markup is verified
  // through /api/raw; until then the bundled snapshot is kept (the page hides it after 5 days).
  if (!ok) throw new Error('places: nothing refreshed');
  out.updatedAt = new Date().toISOString();
  return out;
}

module.exports = { refreshRates, refreshOfficial, refreshQuotes, refreshPlaces, RAW_SOURCES, fetchText, compactQuotes, parseAM };
