// The Apps Script services chwisik's server (apps-script/Code.gs + Oct2026.gs) uses, for the Oracle VM: the same files
// run unchanged in a node:vm context over durable stand-ins (docs/DEVNOTES.md → The VM). Runs inside the script worker
// (script-worker.mjs), one server call at a time, like Apps Script's script lock. Node 18+ standard library only.
//   PropertiesService  a Store in <data>/props (the Script Properties, 9 KB a value)
//   SpreadsheetApp     every spreadsheet (the main one + the backup files) in one Store <data>/docs: a row is a key
//                      "c|<doc>|<sheet>|<row>" (JSON array of cells), a file's sheets and column formats "d|<doc>"
//   ScriptApp          the time triggers, kept in the docs Store ("meta|triggers"); the host runs them (chwisik-api.mjs)
//   UrlFetchApp        synchronous like Apps Script: the worker waits (Atomics.wait) while the host does the request
//   MailApp            handed to the host, which sends it (smtp.mjs) or logs that it could not
//   CacheService       a TTL map in memory; LockService a no-op (one call at a time)
//   HtmlService        <appDir>/<name>.html, templates with <?= ?> / <?!= ?>
// A cell is a string, number or boolean, or an object: {d: ms} a Date, {f: formula}, plus {x: display} when the display
// text came from Google Sheets at the move and differs from what formatCell gives (kept until the cell is written).
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { Store } from './store.mjs';

export const TZ_DEFAULT = 'Asia/Seoul';
const CELL_MAX = 50000;

// ---- small helpers
const toBuf = (x) => Buffer.isBuffer(x) ? x : Array.isArray(x) ? Buffer.from(x.map(b => b & 255)) : x instanceof Uint8Array ? Buffer.from(x) : Buffer.from(String(x), 'utf8');
const signed = buf => [...buf].map(b => (b > 127 ? b - 256 : b));
const blank = v => v === '' || v === null || v === undefined;
export function colNum(letters) { let n = 0; for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64); return n; }

/** Java SimpleDateFormat subset (the tokens Code.gs uses and a few more) in a time zone. */
export function formatDate(date, tz, fmt) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) throw new Error('Exception: Invalid argument: date');
  const zone = !tz || tz === 'KST' ? TZ_DEFAULT : tz === 'GMT' ? 'UTC' : tz;
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' }).formatToParts(d)) parts[p.type] = p.value;
  const p2 = n => String(n).padStart(2, '0');
  const y = Number(parts.year), M = Number(parts.month), dd = Number(parts.day), H = Number(parts.hour) % 24, m = Number(parts.minute), s = Number(parts.second);
  const map = { yyyy: String(y), yy: p2(y % 100), MM: p2(M), M: String(M), dd: p2(dd), d: String(dd), HH: p2(H), H: String(H), mm: p2(m), m: String(m), ss: p2(s), s: String(s), SSS: String(d.getUTCMilliseconds()).padStart(3, '0'), EEE: parts.weekday, E: parts.weekday };
  let out = '';
  for (let i = 0; i < fmt.length;) {
    if (fmt[i] === "'") { const j = fmt.indexOf("'", i + 1); out += j < 0 ? fmt.slice(i + 1) : fmt.slice(i + 1, j); i = j < 0 ? fmt.length : j + 1; continue; }
    const tok = ['yyyy', 'SSS', 'EEE', 'yy', 'MM', 'dd', 'HH', 'mm', 'ss', 'M', 'd', 'H', 'm', 's', 'E'].find(t => fmt.startsWith(t, i));
    if (tok) { out += map[tok]; i += tok.length; } else { out += fmt[i]; i++; }
  }
  return out;
}

/** The display text Google Sheets shows for a value under a number format (the formats chwisik uses). */
export function formatCell(v, fmt) {
  if (v === '' || v === null || v === undefined) return '';
  if (v && typeof v === 'object') {
    if (v.x !== undefined) return String(v.x);
    if (v.f !== undefined) return '';
    if (v.d !== undefined) return formatDate(new Date(v.d), TZ_DEFAULT, 'yyyy-MM-dd HH:mm:ss');
    return '';
  }
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') {
    if (fmt === '#,##0') return Math.round(v).toLocaleString('en-US');
    if (fmt === '#,##0.00') return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (fmt === '0.00') return v.toFixed(2);
    if (fmt === '0') return v.toFixed(0);
    if (Number.isInteger(v)) return String(v);
    return String(parseFloat(v.toPrecision(10)));
  }
  return String(v);
}
/** a stored cell -> what getValues gives */
function cellValue(c) {
  if (c === undefined || c === null) return '';
  if (typeof c !== 'object') return c;
  if (c.d !== undefined) return new Date(c.d);
  if (c.v !== undefined) return c.v && typeof c.v === 'object' && c.v.d !== undefined ? new Date(c.v.d) : c.v;
  return '';
}
/** a value from the server code -> a stored cell */
function toCell(v) {
  if (blank(v)) return '';
  if (v instanceof Date) return { d: v.getTime() };
  if (typeof v === 'number') return isFinite(v) ? v : String(v);
  if (typeof v === 'boolean') return v;
  const s = String(v);
  if (s.length > CELL_MAX) throw new Error('Your input contains more than the maximum of 50000 characters in a single cell.');
  return s;
}

// ---- the spreadsheets
// every change to a file goes through W first, before anything is changed: a nested run (createGasEnv run's `nested`) is stopped there
const W = (env, what) => { if (env.wcheck) env.wcheck(what); };
class Sheet {
  constructor(doc, meta) {
    this.doc = doc; this.meta = meta;   // meta: {sid, name, fmt: {col: fmt}, frozen, maxRows, maxCols}
    this.rows = [];                      // rows[r - 1] = stored cells (trailing blanks cut) or undefined
    this.stale = true; this.last = 0; this.cols = 0;
    const self = this;
    const api = this.api = {
      getName: () => meta.name,
      setName: (n) => { W(doc.env, 'setName'); n = String(n); if (doc.sheets.some(s => s !== self && s.meta.name === n)) throw new Error('A sheet with the name "' + n + '" already exists. Please enter another name.'); meta.name = n; doc.saveMeta(); return api; },
      getSheetId: () => meta.sid,
      getParent: () => doc.api,
      getIndex: () => doc.sheets.indexOf(self) + 1,
      getLastRow: () => { self.fix(); return self.last; },
      getLastColumn: () => { self.fix(); return self.cols; },
      getMaxRows: () => { self.fix(); return Math.max(meta.maxRows || 1000, self.last); },
      getMaxColumns: () => { self.fix(); return Math.max(meta.maxCols || 26, self.cols); },
      insertColumnsAfter: (c, n) => { W(doc.env, 'insertColumnsAfter'); meta.maxCols = api.getMaxColumns() + Number(n); doc.saveMeta(); return api; },
      insertRowsAfter: (r, n) => { W(doc.env, 'insertRowsAfter'); meta.maxRows = api.getMaxRows() + Number(n); doc.saveMeta(); return api; },
      setFrozenRows: (n) => { W(doc.env, 'setFrozenRows'); meta.frozen = Number(n) || 0; doc.saveMeta(); return api; },
      getFrozenRows: () => meta.frozen || 0,
      setFrozenColumns: () => api, setColumnWidth: () => api, autoResizeColumns: () => api, setTabColor: () => api, activate: () => api,
      clear: () => { W(doc.env, 'clear'); self.clearAll(); meta.fmt = {}; doc.saveMeta(); return api; },
      clearContents: () => { self.clearAll(); return api; },
      getDataRange: () => { self.fix(); return self.range(1, 1, Math.max(self.last, 1), Math.max(self.cols, 1)); },
      getRange: (a, b, c, d) => {
        if (typeof a === 'string') {
          let m = /^([A-Z]+):([A-Z]+)$/.exec(a);
          if (m) return self.range(1, colNum(m[1]), api.getMaxRows(), colNum(m[2]) - colNum(m[1]) + 1, true);
          m = /^([A-Z]+)(\d+)$/.exec(a);
          if (m) return self.range(Number(m[2]), colNum(m[1]), 1, 1);
          m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(a);
          if (m) return self.range(Number(m[2]), colNum(m[1]), Number(m[4]) - Number(m[2]) + 1, colNum(m[3]) - colNum(m[1]) + 1);
          throw new Error('Exception: Range not found');
        }
        return self.range(Number(a), Number(b), c == null ? 1 : Number(c), d == null ? 1 : Number(d));
      },
      appendRow: (row) => { self.fix(); self.write(self.last + 1, 1, 1, row.length, [row.map(toCell)]); return api; },
      deleteRow: (r) => { self.deleteRows(Number(r), 1); return api; },
      deleteRows: (r, n) => { self.deleteRows(Number(r), Number(n)); return api; },
      copyTo: (dest) => {
        W(doc.env, 'copyTo');
        const target = doc.env.docById(dest.getId());
        let name = 'Copy of ' + meta.name, k = 2;
        while (target.sheets.some(s => s.meta.name === name)) name = 'Copy of ' + meta.name + ' ' + k++;
        const s = target.addSheet(name, target.sheets.length);
        s.meta.fmt = Object.assign({}, meta.fmt); s.meta.frozen = meta.frozen; s.meta.maxRows = meta.maxRows; s.meta.maxCols = api.getMaxColumns();
        target.saveMeta();
        self.fix();
        if (self.last) s.writeCells(1, self.rows.slice(0, self.last).map(r => (r ? r.slice() : [])));
        return s.api;
      }
    };
  }
  key(r) { return 'c|' + this.doc.id + '|' + this.meta.sid + '|' + r; }
  load(r, cells) { this.rows[r - 1] = cells; this.stale = true; }
  fix() {
    if (!this.stale) return;
    let last = 0, cols = 0;
    for (let i = this.rows.length; i > 0; i--) {
      const row = this.rows[i - 1];
      if (row && row.length) { if (!last) last = i; if (row.length > cols) cols = row.length; }
    }
    this.rows.length = last;
    this.last = last; this.cols = cols; this.stale = false;
  }
  fmtOf(c) { return (this.meta.fmt || {})[c] || ''; }
  /** stored cells as given (rows of cells, row 1 = startRow): one atomic log line */
  writeCells(startRow, rows) {
    W(this.doc.env, 'setValues');
    const sets = {}, dels = [];
    rows.forEach((cells, i) => {
      const arr = cells.slice();
      let n = arr.length; while (n > 0 && blank(arr[n - 1])) n--; arr.length = n;
      for (let j = 0; j < n; j++) if (arr[j] === undefined || arr[j] === null) arr[j] = '';
      this.rows[startRow - 1 + i] = n ? arr : undefined;
      if (n) sets[this.key(startRow + i)] = JSON.stringify(arr); else dels.push(this.key(startRow + i));
    });
    this.doc.env.docs.apply(sets, dels);
    this.stale = true;
  }
  /** cells (already stored form, or null = clear) into rows row.., columns col.. */
  write(row, col, nr, nc, matrix) {
    W(this.doc.env, 'setValues');
    if (row < 1 || col < 1 || nr < 0 || nc < 0) throw new Error('Exception: The coordinates or dimensions of the range are invalid.');
    if (matrix && (matrix.length !== nr || matrix.some(l => !l || l.length !== nc))) {
      throw new Error('Exception: The number of rows in the data does not match the number of rows in the range. The data has ' + matrix.length + ' but the range has ' + nr + '.');
    }
    this.fix();
    const out = [];
    for (let r = 0; r < nr; r++) {
      const idx = row - 1 + r;
      if (!matrix && !this.rows[idx]) { out.push(null); continue; }
      const arr = this.rows[idx] ? this.rows[idx].slice() : [];
      for (let c = 0; c < nc; c++) arr[col - 1 + c] = matrix ? matrix[r][c] : '';
      out.push(arr);
    }
    const sets = {}, dels = [];
    out.forEach((arr, r) => {
      if (!arr) return;
      for (let j = 0; j < arr.length; j++) if (arr[j] === undefined || arr[j] === null) arr[j] = '';
      let n = arr.length; while (n > 0 && blank(arr[n - 1])) n--; arr.length = n;
      this.rows[row - 1 + r] = n ? arr : undefined;
      if (n) sets[this.key(row + r)] = JSON.stringify(arr); else dels.push(this.key(row + r));
    });
    this.doc.env.docs.apply(sets, dels);
    if (row + nr - 1 > (this.meta.maxRows || 1000)) { this.meta.maxRows = row + nr - 1; this.doc.saveMeta(); }
    this.stale = true;
  }
  clearAll() {
    W(this.doc.env, 'clear');
    this.fix();
    const dels = [];
    for (let r = 1; r <= this.rows.length; r++) if (this.rows[r - 1]) dels.push(this.key(r));
    this.doc.env.docs.apply({}, dels);
    this.rows = []; this.stale = true;
  }
  deleteRows(r, n) {
    W(this.doc.env, 'deleteRows');
    this.fix();
    if (r < 1 || r > this.api.getMaxRows()) throw new Error('Exception: Those rows are out of bounds.');
    const sets = {}, dels = [];
    const old = this.rows.length;
    this.rows.splice(r - 1, n);
    for (let i = r; i <= old; i++) {
      const row = this.rows[i - 1];
      if (row && row.length) sets[this.key(i)] = JSON.stringify(row); else dels.push(this.key(i));
    }
    this.doc.env.docs.apply(sets, dels);
    if (this.meta.maxRows) { this.meta.maxRows = Math.max(1, this.meta.maxRows - n); this.doc.saveMeta(); }
    this.stale = true;
  }
  cell(r, c) { const row = this.rows[r - 1]; return row ? row[c - 1] : undefined; }
  range(row, col, nr, nc, whole) {
    const self = this;
    if (!(row >= 1 && col >= 1 && nr >= 1 && nc >= 1)) throw new Error('Exception: The starting row of the range is too small.');
    const grid = (fn) => { self.fix(); const out = new Array(nr); for (let r = 0; r < nr; r++) { const line = new Array(nc); for (let c = 0; c < nc; c++) line[c] = fn(self.cell(row + r, col + c), col + c); out[r] = line; } return out; };
    const range = {
      getRow: () => row, getColumn: () => col, getNumRows: () => nr, getNumColumns: () => nc, getSheet: () => self.api,
      getLastRow: () => row + nr - 1, getLastColumn: () => col + nc - 1,
      getA1Notation: () => '',
      getValues: () => grid(c => cellValue(c)),
      getValue: () => range.getValues()[0][0],
      getDisplayValues: () => grid((c, cc) => formatCell(c, self.fmtOf(cc))),
      getDisplayValue: () => range.getDisplayValues()[0][0],
      getFormulas: () => grid(c => (c && typeof c === 'object' && c.f !== undefined ? String(c.f) : '')),
      getFormula: () => range.getFormulas()[0][0],
      getNumberFormats: () => grid((c, cc) => self.fmtOf(cc) || 'General'),
      setValues: (vals) => {
        if (!Array.isArray(vals) || vals.length !== nr || vals.some(l => !Array.isArray(l) || l.length !== nc)) {
          throw new Error('Exception: The number of rows or columns in the data does not match the range. The data has ' + (vals && vals.length) + ' rows but the range has ' + nr + '.');
        }
        self.write(row, col, nr, nc, vals.map(l => l.map(toCell)));
        return range;
      },
      setValue: (v) => { self.write(row, col, nr, nc, Array.from({ length: nr }, () => Array.from({ length: nc }, () => toCell(v)))); return range; },
      setFormula: (f) => { self.write(row, col, 1, 1, [[{ f: String(f) }]]); return range; },
      clearContent: () => { self.write(row, col, Math.min(nr, Math.max(0, self.rows.length - row + 1)) || 0, nc, null); return range; },
      clear: () => range.clearContent(),
      setNumberFormat: (f) => {   // chwisik formats whole columns (also when it formats one cell of a column)
        W(self.doc.env, 'setNumberFormat');
        const m = self.meta.fmt = self.meta.fmt || {};
        for (let c = col; c < col + nc; c++) m[c] = String(f);
        self.doc.saveMeta();
        return range;
      },
      setFontWeight: () => range, setBackground: () => range, setHorizontalAlignment: () => range, setWrap: () => range, setFontColor: () => range,
      copyTo: (dest) => {   // values, formulas, display overrides; the destination's column formats from these columns
        W(self.doc.env, 'copyTo');
        self.fix();
        const ds = self.doc.env.sheetOf(dest.getSheet());
        const r0 = dest.getRow(), c0 = dest.getColumn();
        const cells = [];
        for (let r = 0; r < nr; r++) { const line = []; for (let c = 0; c < nc; c++) { const v = self.cell(row + r, col + c); line.push(v === undefined ? '' : v); } cells.push(line); }
        ds.write(r0, c0, nr, nc, cells);
        const m = ds.meta.fmt = ds.meta.fmt || {};
        for (let c = 0; c < nc; c++) { const f = self.fmtOf(col + c); if (f) m[c0 + c] = f; else delete m[c0 + c]; }
        ds.doc.saveMeta();
        return range;
      },
      createTextFinder: (text) => {
        let entire = false, exact = false;
        const finder = {
          matchEntireCell: (v) => { entire = !!v; return finder; },
          matchCase: (v) => { exact = !!v; return finder; },
          findNext: () => find(1)[0] || null,
          findAll: () => find(Infinity)
        };
        const find = (most) => {   // the matching cells in reading order, up to `most`
          self.fix();
          const t = exact ? String(text) : String(text).toLowerCase(), out = [];
          const end = Math.min(row + nr - 1, self.last);
          for (let r = row; r <= end && out.length < most; r++) for (let c = col; c < col + nc && out.length < most; c++) {
            const s = formatCell(self.cell(r, c), self.fmtOf(c)), cand = exact ? s : s.toLowerCase();
            if (entire ? cand === t : cand.includes(t)) out.push(self.range(r, c, 1, 1));
          }
          return out;
        };
        return finder;
      }
    };
    return range;
  }
}

class Doc {
  constructor(env, id, meta) {
    this.env = env; this.id = id; this.meta = meta;   // meta: {title, sheets: [{sid, name, fmt, frozen, maxRows, maxCols}], next}
    this.sheets = (meta.sheets || []).map(m => new Sheet(this, m));
    const self = this;
    const api = this.api = {
      getId: () => id, getName: () => meta.title, rename: (n) => { W(env, 'rename'); meta.title = String(n); self.saveMeta(); },
      getUrl: () => (env.cfg.execUrl ? env.cfg.execUrl.replace(/\/exec$/, '') : 'vm:') + '/file/' + id,
      getSheets: () => self.sheets.map(s => s.api),
      getNumSheets: () => self.sheets.length,
      getSheetByName: (n) => { const s = self.sheets.find(x => x.meta.name === String(n)); return s ? s.api : null; },
      insertSheet: (n, index) => {
        if (n === undefined || n === null) { let k = self.sheets.length + 1; n = 'Sheet' + k; while (self.sheets.some(s => s.meta.name === n)) n = 'Sheet' + ++k; }
        n = String(n);
        if (self.sheets.some(s => s.meta.name === n)) throw new Error('Exception: A sheet with the name "' + n + '" already exists. Please enter another name.');
        return self.addSheet(n, index === undefined || index === null ? self.sheets.length : Number(index)).api;
      },
      deleteSheet: (sh) => {
        W(env, 'deleteSheet');
        const s = self.sheets.find(x => x.api === sh);
        if (!s) throw new Error('Exception: Sheet not found');
        if (self.sheets.length === 1) throw new Error("Exception: You can't remove all the sheets in a document.");
        s.clearAll();
        self.sheets.splice(self.sheets.indexOf(s), 1);
        self.saveMeta();
      },
      setSpreadsheetTimeZone: () => {}, getSpreadsheetTimeZone: () => TZ_DEFAULT,
      getActiveSheet: () => self.sheets[0] && self.sheets[0].api
    };
  }
  addSheet(name, index) {
    W(this.env, 'insertSheet');
    const m = { sid: this.meta.next = (this.meta.next || 0) + 1, name, fmt: {}, frozen: 0, maxRows: 1000, maxCols: 26 };
    const s = new Sheet(this, m);
    const at = Math.max(0, Math.min(index, this.sheets.length));
    this.sheets.splice(at, 0, s);
    this.saveMeta();
    return s;
  }
  saveMeta() { this.meta.sheets = this.sheets.map(s => s.meta); this.env.docs.set('d|' + this.id, JSON.stringify(this.meta)); }
}

// ---- the script cache
export class TtlCache {
  constructor() { this.m = new Map(); }
  get(k) { const e = this.m.get(k); if (!e) return null; if (e.exp <= Date.now()) { this.m.delete(k); return null; } return e.v; }
  put(k, v, ttl) {
    v = String(v);
    if (v.length > 100000) throw new Error('Exception: Argument too large: value');
    if (this.m.size > 20000) this.sweep();
    this.m.set(String(k), { v, exp: Date.now() + 1000 * Math.min(Math.max(Number(ttl) || 600, 1), 21600) });
  }
  remove(k) { this.m.delete(String(k)); }
  sweep() { const now = Date.now(); for (const [k, e] of this.m) if (e.exp <= now) this.m.delete(k); if (this.m.size > 20000) this.m.clear(); }
}

// ---- Html
function htmlOutput(content) {
  const out = { content, title: '', metas: [] };
  Object.assign(out, {
    getContent: () => out.content, setContent: (c) => { out.content = String(c); return out; }, append: (c) => { out.content += String(c); return out; },
    setTitle: (t) => { out.title = String(t); return out; }, getTitle: () => out.title,
    addMetaTag: (n, c) => { out.metas.push([String(n), String(c)]); return out; },
    setXFrameOptionsMode: () => out, setSandboxMode: () => out, setFaviconUrl: () => out
  });
  return out;
}
function evaluateTemplate(src, data) {
  return src.replace(/<\?(!?=)?([\s\S]*?)\?>/g, (all, kind, code) => {
    if (!kind) throw new Error('internal: scriptlets without output are not supported here');
    // eslint-disable-next-line no-new-func
    const v = Function('data', 'with (data) { return (' + code + '); }')(data);
    const s = v === undefined || v === null ? '' : String(v);
    return kind === '!=' ? s : s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  });
}

/**
 * The context with Code.gs loaded. dataDir holds props/ and docs/; appDir the .html files; serverFiles the .gs files in
 * load order; cfg {ownerEmail, execUrl, apiUrl, photoKey, fetchHosts, allowHttp}; hooks {fetch(req) -> res (synchronous), mail(m),
 * now()}. run(expr or fn) = one execution: the server files run again first, so every global starts fresh like a new
 * Apps Script execution, then the call; both stores are fsynced before it returns.
 */
export function createGasEnv({ dataDir, appDir, serverFiles, cfg = {}, hooks = {} }) {
  const props = new Store(dataDir ? path.join(dataDir, 'props') : null);
  const docs = new Store(dataDir ? path.join(dataDir, 'docs') : null, { valueMax: Infinity, compactBytes: cfg.docsCompactBytes ?? 32 * 1024 * 1024 });
  const cache = new TtlCache();
  const env = { cfg, docs, props, cache, docMap: new Map(), active: { email: '' } };
  // the files, from the docs store. A file's rows are parsed when an execution first opens it (docById); after every
  // execution all files but the main one are dropped again (unload), so the backup files (Code.gs backupTo_: up to 21
  // copies of the data) cost only their stored text, not parsed rows. Writes are in the store at once, so dropping is safe.
  for (const k of docs.map.keys()) if (k.startsWith('d|')) env.docMap.set(k.slice(2), null);
  const loadDoc = (id) => {
    const d = new Doc(env, id, JSON.parse(docs.get('d|' + id)));
    const bySid = new Map(d.sheets.map(sh => [String(sh.meta.sid), sh]));
    const prefix = 'c|' + id + '|';
    for (const [k, v] of docs.map) {
      if (!k.startsWith(prefix)) continue;
      const parts = k.split('|'), sh = bySid.get(parts[2]);
      if (sh) sh.load(Number(parts[3]), JSON.parse(v));
    }
    env.docMap.set(id, d);
    return d;
  };
  env.docById = (id) => {
    id = String(id);
    if (!env.docMap.has(id)) throw new Error('Exception: Unexpected error while getting the method or property openById on object SpreadsheetApp.');
    return env.docMap.get(id) || loadDoc(id);
  };
  env.unload = () => { const main = env.mainId(); for (const id of env.docMap.keys()) if (id !== main) env.docMap.set(id, null); };
  env.sheetOf = (api) => { for (const d of env.docMap.values()) if (d) for (const sh of d.sheets) if (sh.api === api) return sh; throw new Error('internal: unknown sheet'); };
  env.mainId = () => docs.get('meta|main') || '';
  env.createDoc = (title, id) => {
    W(env, 'create');
    id = id || randomBytes(18).toString('base64url');
    const d = new Doc(env, id, { title: String(title), sheets: [], next: 0 });
    env.docMap.set(id, d);
    d.saveMeta();
    return d;
  };

  // triggers
  const triggers = () => { try { return JSON.parse(docs.get('meta|triggers') || '[]'); } catch (e) { return []; } };
  const saveTriggers = (list) => docs.set('meta|triggers', JSON.stringify(list));
  const trigApi = t => ({ getHandlerFunction: () => t.fn, getUniqueId: () => t.uid, getEventType: () => 'CLOCK', getTriggerSource: () => 'CLOCK' });
  const builder = (fn) => {
    const t = { uid: String(Date.now()) + randomBytes(3).toString('hex'), fn: String(fn), kind: '', hour: 0, minute: 0, every: 1 };
    const b = {
      timeBased: () => b, inTimezone: () => b,
      everyMinutes: (n) => { t.kind = 'minutes'; t.every = Number(n); return b; },
      everyHours: (n) => { t.kind = 'minutes'; t.every = 60 * Number(n); return b; },
      everyDays: (n) => { if (t.kind !== 'minutes') t.kind = 'daily'; t.every = Number(n); return b; },
      atHour: (h) => { t.kind = 'daily'; t.hour = Number(h); return b; },
      nearMinute: (m) => { t.minute = Number(m); return b; },
      create: () => { W(env, 'newTrigger'); if (!t.kind) throw new Error('internal: trigger without a schedule'); const l = triggers(); l.push(t); saveTriggers(l); return trigApi(t); }
    };
    return b;
  };

  const none = () => {};
  // A nested run (run's `nested`: a read beside a call that waits on BGF) must not change anything or ask BGF: it may not
  // fetch, send mail, write a property, change a file (W: a sheet, a cell, a format, a trigger; e.g. store setup or an old
  // 폐기목록 getting its new columns) or take the script lock (Code.gs writes under it). Any of these stops it before anything
  // is changed and marks it refused; script-worker.mjs then throws its answer away and the host runs the call again on its
  // own, right after the waiting call (chwisik-api.mjs `again`). Its cache writes are kept only when it was not refused.
  let nestedNow = false, refused = false;
  const refuse = (what) => { refused = true; throw new Error('Exception: not in a read run beside another call: ' + what); };
  env.wcheck = (what) => { if (nestedNow) refuse(what); };   // the files (W above)
  const lockApi = {
    tryLock: () => { if (nestedNow) { refused = true; return false; } return true; },
    waitLock: () => { if (nestedNow) refuse('the script lock'); },
    releaseLock: none, hasLock: () => !nestedNow
  };
  const propsApi = {
    getProperty: k => props.get(String(k)),
    setProperty: (k, v) => { if (nestedNow) refuse('setProperty'); props.set(String(k), String(v)); return propsApi; },
    setProperties: (batch, deleteAll) => { if (nestedNow) refuse('setProperties'); props.setMany(batch, !!deleteAll); return propsApi; },
    deleteProperty: k => { if (nestedNow) refuse('deleteProperty'); props.del(String(k)); return propsApi; },
    deleteAllProperties: () => { if (nestedNow) refuse('deleteAllProperties'); props.clear(); return propsApi; },
    getKeys: () => props.keys(),
    getProperties: () => props.all()
  };
  // A nested run's cache writes wait in `pend` and are kept only when it ends without being refused: Code.gs catches some
  // errors (otherShifts_) and would keep a month built around the refused step under the usual version for an hour.
  const pend = new Map();
  const cput = (k, v, t) => {
    if (!nestedNow) return cache.put(k, v, t);
    v = String(v);
    if (v.length > 100000) throw new Error('Exception: Argument too large: value');
    pend.set(String(k), [v, t]);
  };
  const cget = k => (nestedNow && pend.has(String(k)) ? pend.get(String(k))[0] : cache.get(k));
  const crm = k => { pend.delete(String(k)); cache.remove(k); };
  const cacheApi = {
    get: cget, put: cput, remove: crm,
    getAll: keys => { const o = {}; for (const k of keys) { const v = cget(k); if (v !== null) o[k] = v; } return o; },
    putAll: (values, t) => { for (const [k, v] of Object.entries(values)) cput(k, v, t); },
    removeAll: keys => keys.forEach(crm)
  };
  const response = (res) => {
    const headers = {};
    for (const [k, v] of Object.entries(res.headers || {})) {
      const name = k.toLowerCase() === 'set-cookie' ? 'Set-Cookie' : k;
      headers[name] = Array.isArray(v) ? (v.length === 1 ? v[0] : v) : v;
    }
    const body = Buffer.from(res.body || '', 'base64');
    return {
      getResponseCode: () => res.code, getContentText: () => body.toString('utf8'), getAllHeaders: () => headers, getHeaders: () => headers,
      getContent: () => signed(body), getBlob: () => ({ getBytes: () => signed(body), getDataAsString: () => body.toString('utf8') })
    };
  };
  const fetchApi = {
    fetch: (url, params) => {
      if (nestedNow) refuse('UrlFetchApp');   // its answer would go to the waiting call's request (script-worker.mjs fetchWait)
      url = String(url); params = params || {};
      let u = null;
      try { u = new URL(url); } catch (e) { throw new Error('Exception: Invalid argument: ' + url); }
      const hosts = cfg.fetchHosts || ['store.bgfretail.com', 'oauth2.googleapis.com'];
      if (!(u.protocol === 'https:' || (cfg.allowHttp && u.protocol === 'http:')) || !hosts.includes(u.host) && !hosts.includes(u.hostname)) throw new Error('Exception: fetch not allowed on the VM: ' + u.host);
      const headers = Object.assign({}, params.headers || {});
      let payload = null;
      if (params.payload !== undefined && params.payload !== null) {
        if (typeof params.payload === 'string') payload = Buffer.from(params.payload, 'utf8');
        else if (Array.isArray(params.payload) || params.payload instanceof Uint8Array || Buffer.isBuffer(params.payload)) payload = toBuf(params.payload);
        else payload = Buffer.from(new URLSearchParams(params.payload).toString(), 'utf8');
        if (params.contentType) headers['Content-Type'] = params.contentType;
        else if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      }
      const res = hooks.fetch({ url, method: String(params.method || (payload ? 'post' : 'get')).toUpperCase(), headers, body: payload ? payload.toString('base64') : null,
        follow: params.followRedirects !== false });
      if (res.error) throw new Error('Exception: ' + res.error);
      if (res.code >= 400 && !params.muteHttpExceptions) throw new Error('Exception: Request failed for ' + u.origin + ' returned code ' + res.code);
      return response(res);
    },
    fetchAll: (reqs) => reqs.map(r => fetchApi.fetch(typeof r === 'string' ? r : r.url, r))
  };
  const pages = new Map();
  const pageFile = (name) => {
    name = String(name);
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error('Exception: No HTML file named ' + name + ' was found.');
    const file = path.join(appDir, name + '.html');
    let st;
    try { st = fs.statSync(file); } catch (e) { throw new Error('Exception: No HTML file named ' + name + ' was found.'); }
    let p = pages.get(name);
    if (!p || p.mtime !== st.mtimeMs || p.size !== st.size) { p = { mtime: st.mtimeMs, size: st.size, html: fs.readFileSync(file, 'utf8') }; pages.set(name, p); }
    return p.html;
  };
  const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
  /** 사진첩: the ids of a store's pictures that have a mid-size copy (<id>.m.jpg, written by chwisik-api.mjs) */
  const midIds = (store) => {
    if (!dataDir || !/^[A-Za-z0-9-]{1,40}$/.test(String(store))) return [];
    let names;
    try { names = fs.readdirSync(path.join(dataDir, 'photos', String(store))); } catch (e) { return []; }
    return names.filter(n => /^[0-9a-f]{32}\.m\.jpg$/.test(n)).map(n => n.slice(0, 32));
  };

  // makeCtx: a second one serves a read while the first is waiting on BGF (run's `nested`); both see the same stores and cache
  const makeCtx = () => vm.createContext({
    console: { log: none, info: none, warn: none, error: (...a) => (hooks.log || none)('console.error', ...a) },
    Logger: { log: none },
    CHWISIK_VM: { execUrl: cfg.execUrl || '', apiUrl: cfg.apiUrl || '', photoKey: cfg.photoKey || '', midIds },
    PropertiesService: { getScriptProperties: () => propsApi, getUserProperties: () => propsApi },
    CacheService: { getScriptCache: () => cacheApi, getUserCache: () => cacheApi },
    LockService: { getScriptLock: () => lockApi },
    SpreadsheetApp: {
      getActive: () => env.docById(env.mainId()).api,
      getActiveSpreadsheet: () => env.docById(env.mainId()).api,
      openById: (id) => env.docById(String(id)).api,
      create: (name) => { const d = env.createDoc(name); d.addSheet('Sheet1', 0); return d.api; },
      flush: none,
      getUi: () => { throw new Error('Exception: Cannot call SpreadsheetApp.getUi() from this context.'); }
    },
    ScriptApp: {
      getProjectTriggers: () => triggers().map(trigApi),
      deleteTrigger: (t) => { W(env, 'deleteTrigger'); const id = t.getUniqueId(); saveTriggers(triggers().filter(x => x.uid !== id)); },
      newTrigger: builder,
      WeekDay: {}, EventType: { CLOCK: 'CLOCK' }
    },
    Session: {
      getEffectiveUser: () => ({ getEmail: () => String(cfg.ownerEmail || '') }),
      getActiveUser: () => ({ getEmail: () => env.active.email }),
      getScriptTimeZone: () => TZ_DEFAULT
    },
    MailApp: {
      sendEmail: (to, subject, body) => {
        if (nestedNow) refuse('MailApp');
        const m = typeof to === 'object' && to ? { to: to.to, subject: to.subject, body: to.body || to.htmlBody || '' } : { to, subject, body };
        (hooks.mail || none)({ to: String(m.to || ''), subject: String(m.subject || ''), body: String(m.body || '') });
      },
      getRemainingDailyQuota: () => 100
    },
    UrlFetchApp: fetchApi,
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256', SHA_1: 'sha1', MD5: 'md5', SHA_512: 'sha512' }, Charset: { UTF_8: 'utf8', US_ASCII: 'ascii' },
      computeDigest: (algo, d) => signed(createHash(algo).update(toBuf(d)).digest()),
      computeHmacSha256Signature: (d, key) => signed(createHmac('sha256', toBuf(key)).update(toBuf(d)).digest()),
      base64Encode: (d) => toBuf(d).toString('base64'),
      base64EncodeWebSafe: (d) => toBuf(d).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      base64Decode: (s) => signed(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      base64DecodeWebSafe: (s) => signed(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: (d, type, name) => {
        const b = toBuf(d);
        const blob = { getBytes: () => signed(b), getDataAsString: () => b.toString('utf8'), getContentType: () => type || null, getName: () => name || null,
          setName: (n) => { name = n; return blob; }, setContentType: (t) => { type = t; return blob; } };
        return blob;
      },
      formatDate: (d, tz, f) => formatDate(d, tz, String(f)),
      getUuid: () => randomUUID(),
      sleep: (ms) => { Atomics.wait(sleepBuf, 0, 0, Math.min(Math.max(Number(ms) || 0, 0), 300000)); }
    },
    ContentService: {
      MimeType: { JSON: 'application/json', TEXT: 'text/plain', JAVASCRIPT: 'application/javascript', CSV: 'text/csv' },
      createTextOutput: (t) => { const o = { text: String(t === undefined ? '' : t), mime: 'text/plain' }; o.setMimeType = (m) => { o.mime = m; return o; }; o.getContent = () => o.text; o.getMimeType = () => o.mime; return o; }
    },
    HtmlService: {
      XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' }, SandboxMode: { IFRAME: 'IFRAME' },
      createHtmlOutput: (h) => htmlOutput(h === undefined ? '' : String(h)),
      createHtmlOutputFromFile: (name) => htmlOutput(pageFile(name)),
      createTemplateFromFile: (name) => {
        const src = pageFile(name);
        const t = { evaluate: () => htmlOutput(evaluateTemplate(src, t)), getRawContent: () => src };
        return t;
      },
      createTemplate: (src) => { const t = { evaluate: () => htmlOutput(evaluateTemplate(String(src), t)) }; return t; }
    }
  });
  const ctx = makeCtx(), scripts = serverFiles.map(f => new vm.Script(fs.readFileSync(f, 'utf8'), { filename: path.basename(f) }));
  let ctx2 = null;
  const loadCode = (c = ctx) => { for (const s of scripts) s.runInContext(c); };
  loadCode();

  return {
    ctx, props, docs, cache, env,
    triggers,
    /** one execution: fresh globals, then fn(ctx) (or an expression); admin = run as the owner at the editor (adminOnly_) */
    run(fn, { admin = false, nested = false } = {}) {
      // nested: a read run while the execution in progress waits on BGF (script-worker.mjs): its own globals (a second
      // context), the caller's account left as it was, and no unload (the waiting execution may hold a parsed file)
      const c = nested ? (ctx2 || (ctx2 = makeCtx())) : ctx, was = env.active.email;
      if (nested) { nestedNow = true; refused = false; }
      try {
        loadCode(c);
        env.active.email = admin ? String(cfg.ownerEmail || '') : '';
        return typeof fn === 'function' ? fn(c) : vm.runInContext(String(fn), c);
      } finally {
        if (nested) { nestedNow = false; if (!refused) for (const [k, [v, t]] of pend) cache.put(k, v, t); pend.clear(); }
        env.active.email = nested ? was : ''; if (!nested) env.unload(); props.sync(); docs.sync(); }
    },
    /** true when the last nested run tried to fetch, mail, write a property or lock (see refuse): its answer is not valid */
    refused: () => refused,
    sync() { props.sync(); docs.sync(); },
    close() { props.close(); docs.close(); }
  };
}
