// Rateway — standalone web service.
// Serves the single-page app and /api/data with market rates, official central bank rates,
// real provider quotes (Wise comparison API) and named bank / exchange office rates.
// Data refreshes in the background; bundled snapshots in ./data are the fallback.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { refreshRates, refreshOfficial, refreshQuotes, refreshPlaces, RAW_SOURCES, fetchText } = require('./src/sources');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const CACHE_DIR = process.env.CACHE_DIR || path.join(ROOT, '.cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

// how often each data set is refreshed (hours)
const EVERY = { rates: 3, official: 6, quotes: 20, places: 20 };
const REFRESH = { rates: refreshRates, official: refreshOfficial, quotes: refreshQuotes, places: refreshPlaces };

const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const store = {};
for (const k of Object.keys(EVERY)) {
  store[k] = readJSON(path.join(CACHE_DIR, k + '.json')) || readJSON(path.join(DATA_DIR, k + '.json'));
}
const meta = readJSON(path.join(CACHE_DIR, 'meta.json')) || {};   // last successful refresh per data set
const running = {};
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function refresh(k) {
  if (running[k]) return;
  running[k] = true;
  try {
    const next = await REFRESH[k](store[k], store);
    if (next) {
      store[k] = next;
      meta[k] = { ok: new Date().toISOString() };
      fs.writeFileSync(path.join(CACHE_DIR, k + '.json'), JSON.stringify(next));
      log('refreshed', k);
    }
  } catch (e) {
    meta[k] = Object.assign({}, meta[k], { error: String(e && e.message || e).slice(0, 200), at: new Date().toISOString() });
    log('refresh failed', k, e && e.message);
  } finally {
    running[k] = false;
    try { fs.writeFileSync(path.join(CACHE_DIR, 'meta.json'), JSON.stringify(meta)); } catch {}
  }
}
const stale = k => !meta[k] || !meta[k].ok || (Date.now() - Date.parse(meta[k].ok)) / 36e5 >= EVERY[k];
async function tick() {
  // rates first (others use them for sanity checks), quotes last (slowest)
  for (const k of ['rates', 'official', 'places', 'quotes']) if (stale(k)) await refresh(k);
}
setTimeout(tick, 2000);
setInterval(tick, 10 * 60 * 1000);

// ---------------- HTTP ----------------
const page = () => fs.readFileSync(path.join(ROOT, 'public', 'index.html'));
const rawCache = {};
function send(res, code, body, type, extra) {
  res.writeHead(code, Object.assign({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' }, extra || {}));
  res.end(body);
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return send(res, 200, page(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
    }
    if (url.pathname === '/api/data') {
      const body = JSON.stringify({ rates: store.rates, official: store.official, quotes: store.quotes, places: store.places, status: meta });
      return send(res, 200, body, 'application/json; charset=utf-8', { 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' });
    }
    if (url.pathname === '/api/status') {
      return send(res, 200, JSON.stringify({ status: meta, running }), 'application/json; charset=utf-8');
    }
    // first part of a fixed source page, to help maintain the parsers (only the listed sources, cached 1 h)
    if (url.pathname === '/api/raw') {
      const src = url.searchParams.get('src');
      if (!RAW_SOURCES[src]) return send(res, 404, 'unknown source', 'text/plain');
      const c = rawCache[src];
      if (!c || Date.now() - c.t > 36e5) rawCache[src] = { t: Date.now(), body: (await fetchText(RAW_SOURCES[src])).slice(0, 200000) };
      return send(res, 200, rawCache[src].body, 'text/plain; charset=utf-8');
    }
    if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain');
    send(res, 404, 'Not found', 'text/plain');
  } catch (e) {
    send(res, 502, 'Upstream error: ' + String(e && e.message || e).slice(0, 200), 'text/plain');
  }
});
server.listen(PORT, () => log('Rateway listening on', PORT));
