// Daily data refresh for Tehran_Seasonax (runs every night at 03:00 Tehran time via GitHub Actions).
// - Reads the asset list from the CATALOG block inside public/index.html (single source of truth).
// - Downloads every asset's full daily history from hidevs/tabloo (GitHub raw) and rewrites ONLY the
//   embedded `const RAW=...` data block of the page. Nothing else in the page is touched.
// - Everything is in Toman (IRT). Rial (IRR) would be divided by 10; any other unit is rejected.
// - One failing asset never blocks the others; a failing asset simply keeps its previous data.
// - The Total Index (TEPIX, source:'file') does NOT come from the internet: it is read from the file
//   tepix-data/tepix.json that you upload to the repository yourself (same format as the TSETMC history export:
//   {"indexB2":[{"dEven":20261228,"xNivInuClMresIbs":11197130.3,...}, ...]}). The whole file replaces the stored TEPIX history.
// Needs Node 18+ (global fetch). No dependencies.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const HTML_PATH = fileURLToPath(new URL('../public/index.html', import.meta.url));
const BASE = process.env.TABLOO_BASE || 'https://raw.githubusercontent.com/hidevs/tabloo/main/data/history/';
// Jalali yyyymmdd. For "anchor" assets (USD, Gold 18K) rows older than this day are never touched;
// this day and everything after it are re-read from Tabloo. "full" assets are always replaced by Tabloo's full history.
const REFRESH_FROM = 14050915;

const TEPIX_FILE = fileURLToPath(new URL('../tepix-data/tepix.json', import.meta.url));

// ---- Gregorian -> Jalali (jalaali-js algorithm, valid 1178-1633 AP) ----
const _div = (a, b) => Math.trunc(a / b), _mod = (a, b) => a - Math.trunc(a / b) * b;
const BREAKS = [-61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192, 2262, 2324, 2394, 2456, 3178];
function jalCal(jy) {
  let gy = jy + 621, leapJ = -14, jp = BREAKS[0], jump = 0, jm;
  for (let i = 1; i < BREAKS.length; i++) { jm = BREAKS[i]; jump = jm - jp; if (jy < jm) break; leapJ += _div(jump, 33) * 8 + _div(_mod(jump, 33), 4); jp = jm; }
  const n = jy - jp;
  leapJ += _div(n, 33) * 8 + _div(_mod(n, 33) + 3, 4);
  if (_mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = _div(gy, 4) - _div((_div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  let m = n; if (jump - m < 6) m = m - jump + _div(jump + 4, 33) * 33;
  let leap = _mod(_mod(m + 1, 33) - 1, 4); if (leap === -1) leap = 4;
  return { gy, march, leap };
}
const g2d = (gy, gm, gd) => { let d = _div((gy + _div(gm - 8, 6) + 100100) * 1461, 4) + _div(153 * _mod(gm + 9, 12) + 2, 5) + gd - 34840408; return d - _div(_div(gy + 100100 + _div(gm - 8, 6), 100) * 3, 4) + 752; };
function d2g(jdn) {
  let j = 4 * jdn + 139361631; j += _div(_div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = _div(_mod(j, 1461), 4) * 5 + 308, gd = _div(_mod(i, 153), 5) + 1, gm = _mod(_div(i, 153), 12) + 1;
  return { gy: _div(j, 1461) - 100100 + _div(8 - gm, 6), gm, gd };
}
function toJalali(gy, gm, gd) {
  const jdn = g2d(gy, gm, gd);
  let jy = d2g(jdn).gy - 621; const r = jalCal(jy), jdn1f = g2d(r.gy, 3, r.march);
  let k = jdn - jdn1f;
  if (k >= 0) { if (k <= 185) return [jy, 1 + _div(k, 31), _mod(k, 31) + 1]; k -= 186; }
  else { jy -= 1; k += 179; if (r.leap === 1) k += 1; }
  return [jy, 7 + _div(k, 30), _mod(k, 30) + 1];
}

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
  const factor = cur === 'IRT' ? 1 : cur === 'IRR' ? 0.1 : NaN;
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

// TEPIX: read tepix-data/tepix.json (your own upload). The file replaces the stored history completely.
// Days that are missing in the file stay missing (nothing is invented or filled in).
async function readFileSeries(a) {
  let text;
  try { text = await readFile(TEPIX_FILE, 'utf8'); } catch { throw new Error('tepix-data/tepix.json was not found'); }
  text = text.replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('tepix-data/tepix.json is empty - waiting for your data (previous data kept)');
  let json; try { json = JSON.parse(text); } catch (e) { throw new Error('tepix-data/tepix.json is not valid JSON: ' + e.message); }
  const list = Array.isArray(json) ? json : (json.indexB2 || json.data || json.history || []);
  if (!Array.isArray(list)) throw new Error('tepix-data/tepix.json: could not find the list of candles (expected {"indexB2":[...]})');
  const byDay = new Map(); let bad = 0, dup = 0; const badSamples = [];
  for (const x of list) {
    const d = Number(x && (x.dEven ?? x.date)), v = Number(x && (x.xNivInuClMresIbs ?? x.close));
    const y = Math.floor(d / 10000), mo = Math.floor(d / 100) % 100, da = d % 100;
    const t = new Date(Date.UTC(y, mo - 1, da));
    const okDate = Number.isInteger(d) && y >= 1990 && y <= 2100 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === da;
    if (!okDate || !(v > 0) || !isFinite(v)) { bad++; if (badSamples.length < 3) badSamples.push(JSON.stringify(x).slice(0, 120)); continue; }
    if (byDay.has(d)) dup++;
    byDay.set(d, v);                                   // the later line of the file wins
  }
  if (bad) console.warn(`${a.id}: skipped ${bad} unreadable row(s), e.g. ${badSamples.join(' | ')}`);
  if (dup) console.warn(`${a.id}: ${dup} date(s) appeared twice, the later row was used`);
  if (byDay.size < 30) throw new Error(`tepix-data/tepix.json has only ${byDay.size} usable candle(s) - need at least 30 (previous data kept)`);
  const rows = [...byDay.keys()].sort((p, q) => p - q).map((d) => {
    const y = Math.floor(d / 10000), mo = Math.floor(d / 100) % 100, da = d % 100;
    const [jy, jm, jd] = toJalali(y, mo, da), p2 = (n) => String(n).padStart(2, '0');
    return { k: jy * 10000 + jm * 100 + jd, c: round1(byDay.get(d)), w: persianWeekday({ t_tehran: `${y}-${p2(mo)}-${p2(da)}` }) };
  });
  for (let i = 1; i < rows.length; i++) if (rows[i].k <= rows[i - 1].k) throw new Error('date conversion produced a non-increasing day: ' + rows[i].k);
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

try {
  const { readdir } = await import('node:fs/promises');
  const others = (await readdir(fileURLToPath(new URL('../tepix-data/', import.meta.url)))).filter((f) => f !== 'tepix.json' && f !== 'README.md');
  if (others.length) console.log(`::warning title=tepix-data::Ignored file(s) in tepix-data/: ${others.join(', ')} - only tepix.json is read (upload with exactly that name)`);
} catch {}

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
    if (a.source === 'file') {                           // TEPIX: your own file, whole history replaced
      const rows = await readFileSeries(a), before = raw[a.id] ? raw[a.id].k.length : 0, lastBefore = before ? raw[a.id].k[before - 1] : '-';
      raw[a.id] = toRaw(rows);
      console.log(`${a.id.padEnd(11)} ${before} -> ${rows.length} rows, ${rows[0].k} .. ${rows[rows.length - 1].k} (was last ${lastBefore}) [from tepix-data/tepix.json]`);
      continue;
    }
    const fresh = normalize(a, await getJson(BASE + a.symbol + '.json'));
    const before = raw[a.id] ? raw[a.id].k.length : 0, lastBefore = before ? raw[a.id].k[before - 1] : '-';
    raw[a.id] = update(a, raw[a.id], fresh);
    const n = raw[a.id].k.length;
    console.log(`${a.id.padEnd(11)} ${before} -> ${n} rows, ${raw[a.id].k[0]} .. ${raw[a.id].k[n - 1]} (was last ${lastBefore})`);
  } catch (e) {
    failed.push(a.id);
    console.error(`${a.id}: ${e.message}`);
    console.log(`::warning title=Data update (${a.id})::${e.message}`);
  }
}

const newText = JSON.stringify(raw);
if (newText !== oldText) {
  await writeFile(HTML_PATH, html.slice(0, ri + 'const RAW='.length) + newText + html.slice(re), 'utf8');
  console.log('public/index.html updated.');
} else console.log('No change.');
if (failed.length === catalog.length) { console.error('Every asset failed - nothing was updated.'); process.exit(1); }
if (failed.length) console.log(`Finished with ${failed.length} skipped asset(s): ${failed.join(', ')}`);
