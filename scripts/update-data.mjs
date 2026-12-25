// Daily data refresh for Tehran_Seasonax.
// Reads the two daily OHLC histories published by hidevs/tabloo (GitHub raw) and updates
// ONLY the embedded `const RAW=...` data line inside public/index.html. Nothing else in the page is touched.
// No dependencies. Needs Node 18+ (global fetch). Exits with code 1 on any problem and leaves the file untouched.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const HTML_PATH = fileURLToPath(new URL('../public/index.html', import.meta.url));
const BASE = process.env.TABLOO_BASE || 'https://raw.githubusercontent.com/hidevs/tabloo/main/data/history/';
const SOURCES = { usd: 'USD_IRR_FREE', gold: 'GOLD_18K_IRR' };
// Jalali yyyymmdd. Rows older than this day are kept exactly as they are in the page;
// this day and everything after it is re-read from Tabloo on every run (1405/09/15 = mid Azar 1405).
const REFRESH_FROM = 14050915;

const START = 'const RAW=';
const END = ';\nconst INST=';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round1 = (v) => Math.round(v * 10) / 10;

async function getJson(url) {
  let last;
  for (let i = 1; i <= 4; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60000), headers: { 'user-agent': 'tehran-seasonax-updater' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) {
      last = e;
      console.warn(`fetch failed (${i}/4) ${url}: ${e.message}`);
      await sleep(4000 * i);
    }
  }
  throw new Error('could not download ' + url + ': ' + last.message);
}

// Saturday = 0 ... Friday = 6 (same convention the page already uses)
function persianWeekday(c) {
  const day = (c.t_tehran || new Date(Date.parse(c.t) + 3.5 * 3600e3).toISOString()).slice(0, 10);
  const [y, m, d] = day.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 1) % 7;
}

function normalize(symbol, payload) {
  const cur = payload && payload.meta && payload.meta.currency;
  const factor = cur === 'IRT' ? 1 : cur === 'IRR' ? 0.1 : NaN;      // the page works ONLY in Toman (IRT); Rial (IRR) would be divided by 10
  if (!isFinite(factor)) throw new Error(`${symbol}: unexpected currency "${cur}"`);
  if (!payload.data || payload.data.length < 1000) throw new Error(`${symbol}: too few candles (${payload.data && payload.data.length})`);
  const map = new Map();
  for (const c of payload.data) {
    const k = Number(String(c.date_jalali).replace(/\//g, ''));
    const close = Number(c.close) * factor;
    if (!Number.isInteger(k) || k < 13000101 || !(close > 0) || !isFinite(close)) throw new Error(`${symbol}: bad candle ${JSON.stringify(c)}`);
    map.set(k, { k, c: round1(close), w: persianWeekday(c) });
  }
  return [...map.values()].sort((a, b) => a.k - b.k);
}

function merge(name, existing, fresh) {
  const cut = existing.k.findIndex((k) => k >= REFRESH_FROM);
  const keep = cut === -1 ? existing.k.length : cut;
  // safety: the freshly downloaded series must agree with what is already in the page (same unit, same market)
  const fm = new Map(fresh.map((r) => [r.k, r.c]));
  const ratios = [];
  for (let i = Math.max(0, keep - 25); i < keep; i++) { const f = fm.get(existing.k[i]); if (f) ratios.push(f / existing.c[i]); }
  if (ratios.length < 5) throw new Error(`${name}: not enough overlapping days with the existing data (${ratios.length})`);
  ratios.sort((a, b) => a - b);
  const med = ratios[ratios.length >> 1];
  if (med < 0.8 || med > 1.25) throw new Error(`${name}: new data does not match existing data (median ratio ${med.toFixed(3)}) - update aborted`);

  const k = existing.k.slice(0, keep), c = existing.c.slice(0, keep), w = existing.w.slice(0, keep).split('');
  for (const r of fresh) if (r.k >= REFRESH_FROM && (!k.length || r.k > k[k.length - 1])) { k.push(r.k); c.push(r.c); w.push(String(r.w)); }
  // if Tabloo happens to be behind the page, never drop days the page already has
  const freshLast = fresh[fresh.length - 1].k;
  for (let i = keep; i < existing.k.length; i++) if (existing.k[i] > freshLast) { k.push(existing.k[i]); c.push(existing.c[i]); w.push(existing.w[i]); }

  for (let i = 1; i < k.length; i++) if (k[i] <= k[i - 1]) throw new Error(`${name}: dates not increasing at ${k[i]}`);
  const jump = c[c.length - 1] / c[c.length - 2];
  if (jump > 3 || jump < 1 / 3) throw new Error(`${name}: implausible last-day move (x${jump.toFixed(2)})`);
  return { k, c, w: w.join('') };
}

const html = await readFile(HTML_PATH, 'utf8');
const i = html.indexOf(START), j = html.indexOf(END, i);
if (i < 0 || j < 0) throw new Error('data block not found in public/index.html');
const oldText = html.slice(i + START.length, j);
const raw = JSON.parse(oldText);

for (const [name, symbol] of Object.entries(SOURCES)) {
  const payload = await getJson(BASE + symbol + '.json');
  const fresh = normalize(symbol, payload);
  const before = raw[name].k.length, lastBefore = raw[name].k[before - 1];
  raw[name] = merge(name, raw[name], fresh);
  console.log(`${name}: ${before} -> ${raw[name].k.length} rows, last day ${lastBefore} -> ${raw[name].k[raw[name].k.length - 1]}`);
}

const newText = JSON.stringify(raw);
if (newText === oldText) { console.log('No change.'); process.exit(0); }
await writeFile(HTML_PATH, html.slice(0, i + START.length) + newText + html.slice(j), 'utf8');
console.log('public/index.html updated.');
