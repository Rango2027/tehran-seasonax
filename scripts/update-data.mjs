// Daily data refresh for Tehran_Seasonax (runs every night at 03:00 Tehran time via GitHub Actions).
// - Reads the asset list from the CATALOG block inside public/index.html (single source of truth).
// - Downloads every asset's full daily history from hidevs/tabloo (GitHub raw) and rewrites ONLY the
//   embedded `const RAW=...` data block of the page. Nothing else in the page is touched.
// - Everything is in Toman (IRT). Rial (IRR) would be divided by 10; any other unit is rejected.
// - One failing asset never blocks the others; a failing asset simply keeps its previous data.
// Needs Node 18+ (global fetch). No dependencies.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const HTML_PATH = fileURLToPath(new URL('../public/index.html', import.meta.url));
const BASE = process.env.TABLOO_BASE || 'https://raw.githubusercontent.com/hidevs/tabloo/main/data/history/';
// Jalali yyyymmdd. For "anchor" assets (USD, Gold 18K) rows older than this day are never touched;
// this day and everything after it are re-read from Tabloo. "full" assets are always replaced by Tabloo's full history.
const REFRESH_FROM = 14050915;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round1 = (v) => Math.round(v * 10) / 10;

async function getJson(url) {
  let last;
  for (let i = 1; i <= 4; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90000), headers: { 'user-agent': 'tehran-seasonax-updater' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.json();
    } catch (e) { last = e; console.warn(`fetch failed (${i}/4) ${url}: ${e.message}`); await sleep(4000 * i); }
  }
  throw new Error('could not download ' + url + ': ' + last.message);
}

// Saturday = 0 ... Friday = 6 (the convention the page uses)
function persianWeekday(c) {
  const day = (c.t_tehran || new Date(Date.parse(c.t) + 3.5 * 3600e3).toISOString()).slice(0, 10);
  const [y, m, d] = day.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 1) % 7;
}

function normalize(a, payload) {
  const cur = payload && payload.meta && payload.meta.currency;
  const factor = a.unit === 'pts' ? (cur === 'POINTS' ? 1 : NaN) : cur === 'IRT' ? 1 : cur === 'IRR' ? 0.1 : NaN;   // index points stay points; everything else is Toman
  if (!isFinite(factor)) throw new Error(`unexpected currency "${cur}"`);
  if (!payload.data || payload.data.length < 500) throw new Error(`too few candles (${payload.data && payload.data.length})`);
  const map = new Map();
  for (const c of payload.data) {
    const k = Number(String(c.date_jalali).replace(/\//g, ''));
    const close = Number(c.close) * factor;
    if (!Number.isInteger(k) || k < 13000101 || !(close > 0) || !isFinite(close)) throw new Error(`bad candle ${JSON.stringify(c)}`);
    map.set(k, { k, c: round1(close), w: persianWeekday(c) });
  }
  let rows = [...map.values()].sort((x, y) => x.k - y.k);
  if (!a.volatile) {                                   // remove isolated one-day glitches (never for the bubble series)
    const out = [], rr = (x) => Math.max(x, 1 / x);
    for (let i = 0; i < rows.length; i++) {
      if (i > 0 && i < rows.length - 1) {
        const p = rows[i - 1].c, v = rows[i].c, n = rows[i + 1].c;
        if (rr(v / p) > 3 && rr(v / n) > 3 && rr(p / n) < 1.5) { console.warn(`${a.id}: dropped glitch candle ${rows[i].k} (${v})`); continue; }
      }
      out.push(rows[i]);
    }
    rows = out;
  }
  return rows;
}

const toRaw = (rows) => ({ k: rows.map((r) => r.k), c: rows.map((r) => r.c), w: rows.map((r) => r.w).join('') });

function overlapCheck(a, existing, fresh, upTo) {
  const fm = new Map(fresh.map((r) => [r.k, r.c]));
  const ratios = [];
  for (let i = Math.max(0, upTo - 25); i < upTo; i++) { const f = fm.get(existing.k[i]); if (f) ratios.push(f / existing.c[i]); }
  if (ratios.length < 5) throw new Error(`not enough overlapping days with the existing data (${ratios.length})`);
  ratios.sort((x, y) => x - y);
  const med = ratios[ratios.length >> 1];
  if (med < 0.8 || med > 1.25) throw new Error(`new data does not match existing data (median ratio ${med.toFixed(3)}) - skipped`);
}

function update(a, existing, fresh) {
  if (!fresh.length) throw new Error('empty series');
  if (!a.volatile && fresh.length > 1) {               // a normal market never moves x3 in a day: refuse to publish nonsense
    const jump = fresh[fresh.length - 1].c / fresh[fresh.length - 2].c;
    if (jump > 3 || jump < 1 / 3) throw new Error(`implausible last-day move (x${jump.toFixed(2)})`);
  }
  if (!existing || !existing.k || !existing.k.length) return toRaw(fresh);            // first import: everything from the first candle
  if (a.mode !== 'anchor') {                                                              // full history, first candle -> last candle
    overlapCheck(a, existing, fresh, existing.k.length);
    if (fresh.length < existing.k.length * 0.9) throw new Error(`Tabloo series is much shorter than the stored one (${fresh.length} vs ${existing.k.length})`);
    return toRaw(fresh);
  }
  let cut = existing.k.findIndex((k) => k >= REFRESH_FROM); if (cut === -1) cut = existing.k.length;
  overlapCheck(a, existing, fresh, cut);
  const k = existing.k.slice(0, cut), c = existing.c.slice(0, cut), w = existing.w.slice(0, cut).split('');
  for (const r of fresh) if (r.k >= REFRESH_FROM && (!k.length || r.k > k[k.length - 1])) { k.push(r.k); c.push(r.c); w.push(String(r.w)); }
  const freshLast = fresh[fresh.length - 1].k;
  for (let i = cut; i < existing.k.length; i++) if (existing.k[i] > freshLast) { k.push(existing.k[i]); c.push(existing.c[i]); w.push(existing.w[i]); }
  for (let i = 1; i < k.length; i++) if (k[i] <= k[i - 1]) throw new Error(`dates not increasing at ${k[i]}`);
  return { k, c, w: w.join('') };
}

const html = await readFile(HTML_PATH, 'utf8');
const ci = html.indexOf('const CATALOG='), ce = html.indexOf(';\nconst RAW=', ci);
const ri = html.indexOf('const RAW=', ce), re = html.indexOf(';\nconst INST=', ri);
if (ci < 0 || ce < 0 || ri < 0 || re < 0) throw new Error('CATALOG / RAW blocks not found in public/index.html');
const catalog = JSON.parse(html.slice(ci + 'const CATALOG='.length, ce));
const oldText = html.slice(ri + 'const RAW='.length, re);
const raw = JSON.parse(oldText);

const failed = [];
for (const a of catalog) {
  try {
    const payload = a.source === 'file' ? JSON.parse(await readFile(fileURLToPath(new URL('../data/tepix.json', import.meta.url)), 'utf8').catch(() => { throw new Error('data/tepix.json was not produced (TSETMC unreachable from the runner)'); })) : await getJson(BASE + a.symbol + '.json');
    const fresh = normalize(a, payload);
    const before = raw[a.id] ? raw[a.id].k.length : 0, lastBefore = before ? raw[a.id].k[before - 1] : '-';
    raw[a.id] = update(a, raw[a.id], fresh);
    const n = raw[a.id].k.length;
    console.log(`${a.id.padEnd(11)} ${before} -> ${n} rows, ${raw[a.id].k[0]} .. ${raw[a.id].k[n - 1]} (was last ${lastBefore})`);
  } catch (e) {
    failed.push(a.id);
    console.error(`${a.id}: ${e.message}`);
    console.log(`::warning title=Tabloo update (${a.id})::${e.message} - previous data kept`);
  }
}

const newText = JSON.stringify(raw);
if (newText !== oldText) {
  await writeFile(HTML_PATH, html.slice(0, ri + 'const RAW='.length) + newText + html.slice(re), 'utf8');
  console.log('public/index.html updated.');
} else console.log('No change.');
if (failed.length === catalog.length) { console.error('Every asset failed - nothing was updated.'); process.exit(1); }
if (failed.length) console.log(`Finished with ${failed.length} skipped asset(s): ${failed.join(', ')}`);
