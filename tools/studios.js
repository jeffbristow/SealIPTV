#!/usr/bin/env node
/* =====================================================================
 * Seal IPTV — tools/studios.js
 * ---------------------------------------------------------------------
 * Builds seal-iptv/src/main/studios.dat: the streaming services' collections (Disney,
 * Netflix, Prime Video, HBO Max, Hulu … on the Collections page), from Wikipedia's lists of each one's films and
 * shows — lists people keep up to date as titles come out.
 *
 *   node tools/studios.js            writes seal-iptv/src/main/studios.dat
 *   node tools/studios.js --check    only prints what it found
 *
 * Each release ships that file; the apps also fetch it from GitHub every
 * day (seal-iptv/src/main/studios.js), and a GitHub workflow runs this twice
 * a week (.github/workflows/studios.yml), so new titles arrive between releases. A list that comes
 * out much smaller than the last one (a page renamed, a table changed) isn't
 * used: that service keeps its old list, the others are still brought up to
 * date, and the run ends with an error so somebody looks at it.
 *
 * Older apps read the same file: every service needs at least 50 titles, or
 * they refuse all of it (valid() in studios.js).
 *
 * Wikipedia text is CC BY-SA; only titles, years and kinds are taken.
 * ===================================================================== */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'seal-iptv', 'src', 'main', 'studios.dat');
const { pack, unpack } = require('../seal-iptv/src/main/studios');   // scrambled: the titles aren't searchable text
const UA = 'SealIPTV-studios/1.0 (https://github.com/jeffbristow/SealIPTV)';

// each collection: its Wikipedia pages (a trailing "(" = every page whose title starts like that)
const STUDIOS = [
  { id: 'disney', name: 'Disney', words: ['disney', 'disney movies', 'walt disney', 'disney+', 'disney plus'], kinds: ['movie', 'series'],
    pages: [
      { page: 'List of Walt Disney Pictures films', kind: 'movie' },
      { page: 'List of Walt Disney Animation Studios films', kind: 'movie' },
      { page: 'List of Pixar films', kind: 'movie' },
      { page: 'List of Disney+ original films', kind: 'movie' },
      { page: 'List of Disney Channel original films', kind: 'movie' },
      { page: 'List of Disney+ original programming', kind: 'series' }
    ] },
  { id: 'netflix', name: 'Netflix', words: ['netflix', 'netflix originals', 'netflix original'], kinds: ['movie', 'series'],
    pages: [
      { prefix: 'List of Netflix original films (', kind: 'movie' },
      { page: 'List of Netflix original programming', kind: 'series' },
      { prefix: 'List of ended Netflix original programming (', kind: 'series' }
    ] },
  { id: 'prime', name: 'Prime Video', words: ['prime', 'prime video', 'amazon', 'amazon prime', 'amazon originals'], kinds: ['movie', 'series'],
    pages: [
      { page: 'List of Amazon Prime Video original films', kind: 'movie' },
      { page: 'List of Amazon MGM Studios films', kind: 'movie' },
      { page: 'List of Prime Video original programming', kind: 'series' },
      { page: 'List of ended Amazon Prime Video original programming', kind: 'series' }
    ] },
  { id: 'hbo', name: 'HBO Max', words: ['hbo', 'max'], kinds: ['movie', 'series'],
    pages: [
      { page: 'List of HBO original programming', kind: 'series' },
      { page: 'List of HBO Max original programming', kind: 'series' },
      { page: 'List of HBO Films films', kind: 'movie' },
      { page: 'List of HBO Max original films', kind: 'movie' },
      { page: 'List of HBO Documentary Films films', kind: 'movie' }
    ] },
  { id: 'hulu', name: 'Hulu', words: ['hulu originals'], kinds: ['movie', 'series'],
    pages: [
      { page: 'List of Hulu original films', kind: 'movie' },
      { page: 'List of Hulu original programming', kind: 'series' },
      { page: 'List of ended Hulu original programming', kind: 'series' }
    ] },
  { id: 'apple', name: 'Apple TV', words: ['apple', 'apple tv+', 'apple tv plus'], kinds: ['movie', 'series'],
    pages: [
      { page: 'List of Apple TV original films', kind: 'movie' },
      { page: 'List of Apple TV original programming', kind: 'series' }
    ] },
  { id: 'peacock', name: 'Peacock', words: ['peacock originals'], kinds: ['movie', 'series'],
    pages: [
      { page: 'List of Peacock original films', kind: 'movie' },
      { page: 'List of Peacock original programming', kind: 'series' }
    ] },
  { id: 'paramount', name: 'Paramount+', words: ['paramount', 'paramount plus'], kinds: ['movie', 'series'],
    pages: [
      { page: 'List of Paramount+ original films', kind: 'movie' },
      { page: 'List of Paramount+ original programming', kind: 'series' }
    ] },
  { id: 'showtime', name: 'Showtime', words: ['showtime'], kinds: ['series'],
    pages: [{ page: 'List of Showtime original programming', kind: 'series' }] },
  { id: 'starz', name: 'Starz', words: ['starz'], kinds: ['series'],
    pages: [{ page: 'List of Starz original programming', kind: 'series' }] }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastAsked = 0;
/** One request a second, and as long a wait as Wikipedia asks for when it's too many. */
async function api(params) {
  const url = 'https://en.wikipedia.org/w/api.php?format=json&formatversion=2&' + new URLSearchParams(params);
  for (let i = 0; i < 5; i++) {
    await sleep(Math.max(0, lastAsked + 1000 - Date.now()));
    lastAsked = Date.now();
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.ok) return res.json();
    await sleep(Math.min(60, Number(res.headers.get('retry-after')) || 3 * (i + 1)) * 1000);
  }
  throw new Error('Wikipedia answered with an error for ' + JSON.stringify(params));
}
const pagesStarting = async prefix => (await api({ action: 'query', list: 'prefixsearch', pssearch: prefix, pslimit: 50 })).query.prefixsearch.map(x => x.title).filter(t => t.startsWith(prefix));
const html = async page => { const r = await api({ action: 'parse', page, prop: 'text', redirects: 1 }); if (!r.parse) throw new Error('No page: ' + page); return r.parse.text; };

/* ---- HTML tables -> rows of cell text (rowspan / colspan filled in) ---- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };
const text = s => s.replace(/<sup[\s\S]*?<\/sup>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<span[^>]*display:\s*none[^>]*>[\s\S]*?<\/span>/gi, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e] || m)).replace(/\s+/g, ' ').trim();
function tables(doc) {
  const out = [];
  // each table with the sections it's in (its heading and the ones above that: "Exclusive international distribution / Feature films")
  const heads = [...doc.matchAll(/<h([2-4])[^>]*>([\s\S]*?)<\/h[2-4]>/gi)].map(m => ({ at: m.index, level: Number(m[1]), text: text(m[2]) }));
  for (const m of doc.matchAll(/<table[^>]*class="[^"]*wikitable[\s\S]*?<\/table>/gi)) {
    const chain = [];
    for (const h of heads.filter(x => x.at < m.index)) { chain.length = Math.min(chain.length, h.level - 2); chain[h.level - 2] = h.text; }
    const section = chain.filter(Boolean).join(' / ');
    const t = m[0];
    const grid = [], pending = [];   // pending[col] = { text, left } from a rowspan above
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
      const row = [];
      let col = 0;
      const cells = tr.match(/<t[hd][^>]*>[\s\S]*?<\/t[hd]>/gi) || [];
      const fill = () => { while (pending[col] && pending[col].left > 0) { row[col] = pending[col].text; pending[col].left--; col++; } };
      for (const c of cells) {
        fill();
        const open = c.match(/^<t[hd]([^>]*)>/i)[1];
        const rs = Number((open.match(/rowspan="?(\d+)/i) || [])[1] || 1), cs = Number((open.match(/colspan="?(\d+)/i) || [])[1] || 1);
        const v = text(c.replace(/^<t[hd][^>]*>|<\/t[hd]>$/gi, ''));
        for (let k = 0; k < cs; k++) { row[col] = v; if (rs > 1) pending[col] = { text: v, left: rs - 1 }; col++; }
      }
      fill();
      grid.push({ head: /^<tr[^>]*>\s*<th/i.test(tr) && !/<td/i.test(tr), cells: row });
    }
    grid.section = section;
    out.push(grid);
  }
  return out;
}

// sections that aren't the service's own (shown only abroad, bought after release), and single specials.
// Its regional originals, co-productions and shows it carried on do count; "Upcoming" goes by the date (SOON_DAYS).
const NOT_OWN = /international|exclusive|licen[cs]|acquired|distribution|in development|stand-up|specials/i;
// A title Wikipedia still calls upcoming is taken this long before its date: it's in the list by the
// time it's out (only what the playlist has is ever shown).
const SOON_DAYS = 14;

const YEAR = s => { const m = String(s || '').match(/\b(19[2-9]\d|20[0-4]\d)\b/); return m ? Number(m[1]) : 0; };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** The first date in a cell: "November 12, 2021" / "12 November 2021" -> "2021-11-12"; only a year -> "2021"; none -> "" */
function dateOf(s) {
  const t = String(s || '');
  const iso = (y, mon, d) => { const m = MONTHS.indexOf(mon.toLowerCase()) + 1; return m ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : ''; };
  const a = t.match(/\b([A-Z][a-z]+) (\d{1,2}), ((?:19|20)\d\d)/), b = t.match(/\b(\d{1,2}) ([A-Z][a-z]+) ((?:19|20)\d\d)/);
  return (a && iso(a[3], a[1], a[2])) || (b && iso(b[3], b[2], b[1])) || (YEAR(t) ? String(YEAR(t)) : '');
}
const cleanTitle = s => String(s || '').replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/[†‡*§#]+$/g, '').replace(/^["“]|["”]$/g, '').replace(/\s+/g, ' ').trim();

/** One page's titles: the tables with a title column and a date column. */
function titlesOf(doc, kind, now = Date.now()) {
  const last = new Date(now + SOON_DAYS * 86400000).toISOString().slice(0, 10);
  const found = [];
  for (const grid of tables(doc)) {
    if (NOT_OWN.test(grid.section)) continue;
    const head = grid.find(r => r.head);
    if (!head) continue;
    const h = head.cells.map(c => (c || '').toLowerCase());
    const ti = h.findIndex(c => /^(title|film|series|program|programme|show)s?\b/.test(c));
    const di = h.findIndex(c => /(release|premiere|air|date|year|debut|broadcast)/.test(c));
    if (ti < 0 || di < 0) continue;
    for (const r of grid.filter(x => !x.head)) {
      const t = cleanTitle(r.cells[ti]);
      const d = dateOf(r.cells[di]), y = Number(d.slice(0, 4));
      if (!t || t.length > 120 || /^(tba|tbd|untitled)/i.test(t) || !y) continue;
      if (/\((seasons?|series|part|vol\.?)\s*[\d–-]/i.test(t)) continue;   // later seasons of someone else's show
      // not out yet: a day after the next two weeks, or only a year where it's "upcoming" (or next year)
      if (d.length > 4 ? d > last : (y > new Date(now).getUTCFullYear() || /upcoming/i.test(grid.section))) continue;
      found.push(d.length > 4 ? { t, y, k: kind, d } : { t, y, k: kind });
    }
  }
  return found;
}

/**
 * The same title from two pages (HBO's and HBO Max's, a film's cinema and streaming year) once: two
 * entries within a year of each other couldn't be told apart in the playlist, and neither would match.
 */
function once(items) {
  const out = [], by = new Map();
  for (const e of items) {
    const k = e.k + '|' + e.t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const same = (by.get(k) || []).find(x => Math.abs(x.y - e.y) <= 1);
    if (same) { if (!same.d && e.d) { same.d = e.d; same.y = e.y; } continue; }
    if (!by.has(k)) by.set(k, []);
    const c = { ...e };
    by.get(k).push(c);
    out.push(c);
  }
  const at = e => e.d || String(e.y);
  return out.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
}

/** old: the list so far — a service that can't be read, or comes out much smaller, keeps its titles from there. */
async function build(old) {
  const failed = [];
  const out = { about: 'Seal IPTV studio collections, from Wikipedia (CC BY-SA): t title, y year, d date, k movie|series. Built by tools/studios.js.', built: new Date().toISOString().slice(0, 10), studios: [] };
  for (const s of STUDIOS) {
    const before = old && old.studios.find(x => x.id === s.id);
    const items = [];
    const report = [];
    try {
      for (const src of s.pages) {
        const pages = src.prefix ? await pagesStarting(src.prefix) : [src.page];
        for (const p of pages) {
          const got = titlesOf(await html(p), src.kind);
          report.push(`${p}: ${got.length}`);
          items.push(...got);
        }
      }
      const n = once(items).length;
      if (n < 50 || (before && n < before.items.length * 0.8)) throw new Error(`${n} titles${before ? ', was ' + before.items.length : ''} — a page or table has changed`);
    } catch (e) {
      failed.push(`${s.name}: ${e.message}`);
      if (before) out.studios.push(before);
      continue;
    }
    const list = once(items);
    out.studios.push({ id: s.id, name: s.name, words: s.words, items: list });
    console.log(`${s.name}: ${list.length} (${list.filter(x => x.k === 'movie').length} movies, ${list.filter(x => x.k === 'series').length} shows)\n  ` + report.join('\n  '));
  }
  return { data: out, failed };
}

async function main() {
  let old = null;
  try { old = unpack(fs.readFileSync(OUT, 'utf8')); } catch { /* the first one */ }
  const { data, failed } = await build(old);
  if (failed.length) { console.error('NOT UPDATED (the old list is kept):\n  ' + failed.join('\n  ')); process.exitCode = 1; }
  if (process.argv.includes('--check')) { for (const s of data.studios) console.log(s.id, s.items.slice(-8).map(x => `${x.t} (${x.d || x.y})`).join('; ')); return; }
  // the same titles as last time: the file stays as it is (the weekly run commits only real changes)
  if (old && JSON.stringify(old.studios) === JSON.stringify(data.studios)) { console.log('No changes.'); return; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, pack(data));
  console.log('written', OUT, Math.round(fs.statSync(OUT).size / 1024), 'KB');
}

if (require.main === module) main().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
module.exports = { tables, titlesOf, dateOf, once, STUDIOS };   // the tests (seal-iptv/test/studios-test.js)
