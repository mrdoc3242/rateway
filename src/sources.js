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
const strip = h => String(h).replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();
// local-currency units per 1 unit of `cur`, from the EUR-based market rates
const midOf = (R, local, cur) => (R && R[local] && R[cur] ? R[local] / R[cur] : 0);
// keep the most useful rows: plausible, buy <= sell, narrowest spread first
function tidy(rows, R, local, max) {
  const ok = rows.filter(([n, c, b, s]) => n && b > 0 && s > 0 && b <= s && within(b, midOf(R, local, c), 0.06) && within(s, midOf(R, local, c), 0.06));
  const seen = new Set();
  return ok.sort((a, b) => (a[3] - a[2]) / a[3] - (b[3] - b[2]) / b[3])
    .filter(r => { const k = r[0] + '|' + r[1]; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, max);
}
// Armenian banks (allratestoday Markdown mirror). Sections "## ... USD / ... AMD", tables "| Bank | Selling | Buying | ...".
function parseAM(md, R) {
  const rows = [];
  let cur = null;
  for (const line of md.split('\n')) {
    const h = line.match(/^#{2,3}\s.*?\b([A-Z]{3})\b[^|]*\/[^|]*\bAMD\b/);
    if (h) { cur = h[1]; continue; }
    if (/^#{1,3}\s/.test(line)) { cur = null; continue; }
    if (!cur || !line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map(c => c.trim());
    const name = (cells[0] || '').match(/\*\*([^*]+)\*\*/);
    if (!name || /central bank/i.test(name[1])) continue;
    const sell = num(cells[1]), buy = num(cells[2]);
    rows.push([name[1].trim().slice(0, 48), cur, buy, sell]);
  }
  return tidy(rows, R, 'AMD', 40);
}
// Almaty exchange offices (bank.kz): one <table> per currency, rows: name | buy | sell | address
function parseKZ(html, R) {
  const rows = [];
  const parts = html.split('class="currency-table"');
  for (let i = 1; i < parts.length; i++) {
    const codes = strip(parts[i - 1].slice(-4000)).match(/\b[A-Z]{3}\b/g);
    const cur = codes && codes[codes.length - 1];
    if (!cur || !R || !R[cur]) continue;
    const body = parts[i].split(/<\/table>/)[0];
    for (const tr of body.matchAll(/<tr class="currency-row">([\s\S]*?)<\/tr>/g)) {
      const td = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => strip(m[1]));
      if (td.length >= 3) rows.push([td[0].slice(0, 48), cur, num(td[1]), num(td[2])]);
    }
  }
  return tidy(rows, R, 'KZT', 30);
}
// Moscow banks (sravni.ru): Next.js data, query ["bank-rates","v2",{...}] -> [{organization:{name:{short}}, branches:[{rates:[{buy,sell,quoteCurrency}]}]}]
function parseRU(html, R) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return [];
  const qs = (((JSON.parse(m[1]).props || {}).pageProps || {}).initialState || {}).query;
  const rows = [];
  for (const q of (qs && qs.queries) || []) {
    const k = q.queryKey || [];
    if (k[0] !== 'bank-rates' || k[1] !== 'v2' || !k[2] || typeof k[2] !== 'object') continue;
    for (const org of (q.state && q.state.data) || []) {
      const name = org.organization && org.organization.name && org.organization.name.short;
      const best = {};
      for (const br of org.branches || []) for (const r of br.rates || []) {
        const c = r.quoteCurrency; if (!c || !(r.buy > 0) || !(r.sell > 0)) continue;
        const b = best[c] || (best[c] = { buy: 0, sell: Infinity });
        b.buy = Math.max(b.buy, r.buy); b.sell = Math.min(b.sell, r.sell);
      }
      for (const [c, b] of Object.entries(best)) rows.push([String(name || '').slice(0, 48), c, b.buy, b.sell]);
    }
  }
  return tidy(rows, R, 'RUB', 20);
}
const PARSERS = { AM: ['am', parseAM], KZ: ['kz', parseKZ], RU: ['ru', parseRU] };
async function refreshPlaces(prev, store) {
  const out = JSON.parse(JSON.stringify(prev || { c: {} }));
  const R = store.rates && store.rates.rates;
  const report = {};
  for (const [code, [src, parse]] of Object.entries(PARSERS)) {
    try {
      const rows = parse(await fetchText(RAW_SOURCES[src], { timeout: 30000 }), R);
      report[code] = rows.length;
      if (rows.length >= 3 && out.c[code]) { out.c[code].rows = rows; out.c[code].d = today(); }
    } catch (e) { report[code] = 'error: ' + e.message.slice(0, 80); }
  }
  console.log('places', JSON.stringify(report));
  if (!Object.values(report).some(n => n >= 3)) throw new Error('places: nothing refreshed ' + JSON.stringify(report));
  out.updatedAt = new Date().toISOString();
  out.report = report;
  return out;
}

module.exports = { refreshRates, refreshOfficial, refreshQuotes, refreshPlaces, RAW_SOURCES, fetchText, compactQuotes, parseAM, parseKZ, parseRU };
