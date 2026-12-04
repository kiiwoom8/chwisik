#!/usr/bin/env node
// Moves chwisik's data in (docs/DEVNOTES.md → The VM): a dump from Apps Script (Code.gs VM_FNS_.vmDump, taken frozen by
// tools/vm_move.py) becomes the VM's stores in <data> (props/, docs/), the time triggers are made as setup() makes them,
// and <data>/mode becomes `local`. Run with the service stopped (it holds the stores). Node 18+ standard library only.
//   node load.mjs <dump.json> [--data DIR] [--force] [--frozen]   load (refuses a data folder that has data, unless
//                                                     --force; --frozen: writes stay held (FROZEN) until vmFreeze(key, false))
//   node load.mjs <dump.json> --check [--data DIR]     compare the stores with the dump, cell by cell; exit 1 on a difference
// A cell keeps Google's display text (x) only where it differs from what the VM renders from its column's number format,
// so getDisplayValues answers exactly what Google answered. 월별 합계 sheets are QUERY formulas Google computed: only the
// title row and the formula are kept (nothing reads them; the app sums by itself).
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './store.mjs';
import { formatCell } from './gas-env.mjs';

const KNOWN_FMT = new Set(['#,##0', '#,##0.00', '0.00', '0', '@']);
const SUMMARY = '월별 합계';
const isSummary = (name) => name === SUMMARY || name.endsWith(' ' + SUMMARY);
const DROP_PROP = (k) => k === 'FROZEN' || k === 'MOVED_TO' || /^BAK_/.test(k);
const blank = (v) => v === '' || v === null || v === undefined;

/** each column's number format: the most common one under the header row ('' = automatic) */
export function columnFormats(formats, values) {
  const out = {}, w = Math.max(0, ...formats.map(r => r.length));
  for (let c = 0; c < w; c++) {
    const n = new Map();
    for (let r = formats.length > 1 ? 1 : 0; r < formats.length; r++) {
      if (blank(values[r] && values[r][c])) continue;
      const f = formats[r][c] || '';
      n.set(f, (n.get(f) || 0) + 1);
    }
    let best = '', most = 0;
    for (const [f, k] of n) if (k > most) { best = f; most = k; }
    if (!most && formats[0]) best = formats[0][c] || '';
    if (best && best !== 'General' && (KNOWN_FMT.has(best) || /^[#0.,@]+$/.test(best))) out[c + 1] = best;
  }
  return out;
}

/** one dumped cell -> the stored cell (gas-env.mjs), given its column's format */
export function toStored(v, display, formula, fmt) {
  const base = v && typeof v === 'object' && v.$d !== undefined ? { d: v.$d } : v;
  if (formula) {
    const c = { f: formula };
    if (!blank(base)) c.v = base && typeof base === 'object' ? { d: base.d } : base;
    if (!blank(display)) c.x = display;
    return c;
  }
  if (blank(base)) return blank(display) ? '' : { v: '', x: display };
  const shown = formatCell(base, fmt);
  if (display === undefined || display === shown) return base;
  return typeof base === 'object' ? Object.assign({}, base, { x: display }) : { v: base, x: display };
}

/** the sheets of a dump as the docs-store entries: {meta, rows: Map(row -> cells)} per sheet */
export function sheetsOf(dump) {
  let sid = 0;
  return (dump.sheets || []).map((s) => {
    const values = s.values || [], display = s.display || [], formulas = s.formulas || [];
    const fmt = columnFormats(s.formats || [], values);
    const rows = new Map();
    const summary = isSummary(s.name);
    values.forEach((row, r) => {
      if (summary && r > 0 && !(formulas[r] && formulas[r].some(Boolean))) return;
      const cells = row.map((v, c) => {
        const f = formulas[r] ? formulas[r][c] : '';
        if (summary && f) return { f };   // Google's spilled QUERY output is not kept
        return toStored(v, display[r] ? display[r][c] : undefined, f, fmt[c + 1] || '');
      });
      let n = cells.length; while (n > 0 && cells[n - 1] === '') n--;
      if (n) rows.set(r + 1, cells.slice(0, n));
    });
    return { meta: { sid: ++sid, name: s.name, fmt, frozen: s.frozen || 0, maxRows: s.maxRows || 1000, maxCols: s.maxCols || 26 }, rows, summary };
  });
}

export function load(dump, dataDir, { force = false, frozen = false, docId = 'main' } = {}) {
  if (!dump || !Array.isArray(dump.sheets) || !dump.props) throw new Error('not a vmDump');
  const props = new Store(path.join(dataDir, 'props'));
  const docs = new Store(path.join(dataDir, 'docs'), { valueMax: Infinity });
  try {
    if ((props.map.size || docs.map.size) && !force) throw new Error(dataDir + ' has data: --force replaces it');
    const p = {};
    for (const [k, v] of Object.entries(dump.props)) if (!DROP_PROP(k)) p[k] = String(v);
    if (frozen) p.FROZEN = '1';
    props.setMany(p, true);
    const sheets = sheetsOf(dump);
    const sets = {};
    for (const s of sheets) for (const [r, cells] of s.rows) sets['c|' + docId + '|' + s.meta.sid + '|' + r] = JSON.stringify(cells);
    const now = Date.now(), uid = (n) => String(now + n) + 'mv';
    sets['d|' + docId] = JSON.stringify({ title: dump.title || '직원 취식 목록', sheets: sheets.map(s => s.meta), next: sheets.length });
    sets['meta|main'] = docId;
    // as setup() + installLiveTrigger_() make them (Code.gs): nightly at 00:01 KST, liveTick every 5 minutes
    sets['meta|triggers'] = JSON.stringify([
      { uid: uid(1), fn: 'nightly', kind: 'daily', hour: 0, minute: 1, every: 1 },
      { uid: uid(2), fn: 'liveTick', kind: 'minutes', hour: 0, minute: 0, every: 5 }
    ]);
    docs.clear();
    docs.apply(sets, []);
    if (p.LIVE_TRIGGER !== undefined) props.set('LIVE_TRIGGER', uid(2));
    props.sync(); docs.sync();
    props.compact(); docs.compact();
    fs.writeFileSync(path.join(dataDir, 'mode'), 'local\n');
    return { props: Object.keys(p).length, sheets: sheets.map(s => s.meta.name + ' ' + s.rows.size) };
  } finally { props.close(); docs.close(); }
}

/** every cell and property of the stores against the dump: a list of differences (empty = the same) */
export function check(dump, dataDir, { docId = 'main' } = {}) {
  const props = new Store(path.join(dataDir, 'props'));
  const docs = new Store(path.join(dataDir, 'docs'), { valueMax: Infinity });
  const diff = [];
  try {
    const want = {};
    for (const [k, v] of Object.entries(dump.props)) if (!DROP_PROP(k)) want[k] = String(v);
    for (const k of new Set([...Object.keys(want), ...props.keys()])) {
      if (k === 'LIVE_TRIGGER' || k === 'FROZEN') continue;
      if (want[k] !== props.get(k) && !(want[k] === undefined && props.get(k) === null)) diff.push('prop ' + k);
    }
    const meta = JSON.parse(docs.get('d|' + docId) || 'null');
    if (!meta) return ['no spreadsheet in ' + dataDir];
    const byName = new Map(meta.sheets.map(m => [m.name, m]));
    for (const s of dump.sheets) {
      const m = byName.get(s.name);
      if (!m) { diff.push('sheet missing: ' + s.name); continue; }
      byName.delete(s.name);
      if (isSummary(s.name)) continue;
      const fmt = m.fmt || {};
      const rows = Math.max(s.values.length, 0);
      for (let r = 1; r <= rows; r++) {
        const cells = JSON.parse(docs.get('c|' + docId + '|' + m.sid + '|' + r) || '[]');
        const w = Math.max(cells.length, (s.values[r - 1] || []).length);
        for (let c = 1; c <= w; c++) {
          const got = cells[c - 1];
          const v = (s.values[r - 1] || [])[c - 1], d = (s.display[r - 1] || [])[c - 1], f = s.formulas[r - 1] ? s.formulas[r - 1][c - 1] : '';
          // the value getValues gives
          let gv = got === undefined ? '' : got;
          if (gv && typeof gv === 'object') gv = gv.d !== undefined ? { $d: gv.d } : gv.v !== undefined ? (gv.v && typeof gv.v === 'object' ? { $d: gv.v.d } : gv.v) : '';
          const wv = v === undefined ? '' : v;
          if (JSON.stringify(gv) !== JSON.stringify(wv)) { diff.push(s.name + ' ' + r + ',' + c + ' value'); continue; }
          const gd = formatCell(got === undefined ? '' : got, fmt[c] || '');
          if (gd !== (d === undefined ? '' : d)) { diff.push(s.name + ' ' + r + ',' + c + ' display'); continue; }
          const gf = got && typeof got === 'object' && got.f !== undefined ? got.f : '';
          if (gf !== (f || '')) diff.push(s.name + ' ' + r + ',' + c + ' formula');
        }
      }
      const extra = [...docs.keys()].filter(k => k.startsWith('c|' + docId + '|' + m.sid + '|') && Number(k.split('|')[3]) > rows);
      if (extra.length) diff.push(s.name + ': ' + extra.length + ' rows more than the dump');
    }
    for (const name of byName.keys()) diff.push('sheet not in the dump: ' + name);
    return diff;
  } finally { props.close(); docs.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const args = process.argv.slice(2);
  const flag = (n) => { const i = args.indexOf(n); if (i < 0) return null; args.splice(i, 1); return true; };
  const opt = (n, d) => { const i = args.indexOf(n); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
  const dataDir = opt('--data', process.env.CHWISIK_API_DATA || '/var/lib/chwisik-api');
  const doCheck = flag('--check'), force = flag('--force'), frozen = flag('--frozen');
  if (args.length !== 1) { console.error('usage: node load.mjs <dump.json> [--data DIR] [--force] [--frozen] | --check'); process.exit(2); }
  const dump = JSON.parse(fs.readFileSync(args[0], 'utf8'));
  try {
    if (doCheck) {
      const d = check(dump, dataDir);
      if (d.length) { console.log(JSON.stringify({ ok: false, differences: d.length, first: d.slice(0, 30) })); process.exit(1); }
      console.log(JSON.stringify({ ok: true }));
    } else console.log(JSON.stringify(Object.assign({ ok: true }, load(dump, dataDir, { force, frozen }))));
  } catch (e) { console.error(String(e.message || e)); process.exit(1); }
}
