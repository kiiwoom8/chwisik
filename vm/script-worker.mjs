// The script thread of chwisik-api.mjs: holds the Apps Script stand-ins (gas-env.mjs) with Code.gs loaded and runs one
// server call at a time (the host queues them, like Apps Script's script lock). UrlFetchApp is synchronous here, as
// Code.gs expects (it writes LIVE_AT before it asks BGF, logs in, then reads with the cookie): the call is handed to the
// host over `fetchPort` and this thread waits on `flag` (Atomics.wait) until the host has the answer, so the host keeps
// serving HTTP meanwhile. Node 18+ standard library only.
import { parentPort, workerData, receiveMessageOnPort } from 'node:worker_threads';
import { createGasEnv } from './gas-env.mjs';

const { dataDir, appDir, serverFiles, cfg, fetchPort, nestPort, flag } = workerData;
const flagArr = new Int32Array(flag);
const FETCH_WAIT_MS = cfg.fetchWaitMs || 40000;
let fetchSeq = 0;
let netMs = 0, netN = 0;   // this call's time spent waiting on outgoing requests (BGF) and how many, reported with the answer (/api/stats)

const hooks = {
  fetch(req) {
    const f0 = Date.now();
    const n0 = nestedMs;
    try { return fetchWait(req); } finally { netMs += Date.now() - f0 - (nestedMs - n0); netN++; }
  },
  mail(m) { parentPort.postMessage({ type: 'mail', mail: m }); },
  log(...a) { parentPort.postMessage({ type: 'log', text: a.map(String).join(' ').slice(0, 300) }); }
};
// While this thread waits for an outgoing request (BGF is slow: 1-10 s), the host may hand it a read (getMonth, getBoot, ...,
// chwisik-api.mjs NEST_FNS) over nestPort: it runs here at once, in the second context of the same stores (gas-env.mjs run
// `nested`), so a page opening does not wait behind a BGF read. Only reads, one at a time, never inside another nested one;
// the time they take is taken off the waiting call's netMs. A read that tries to change something or ask BGF is stopped
// (gas-env.mjs refuse) and answered { again: true }: the host runs it once more on its own, after the waiting call.
let inNested = false, nestedMs = 0;
function runNested(job) {
  const t0 = Date.now(), saved = [netMs, netN];
  let out;
  inNested = true;
  try { out = runJob(job); } finally { inNested = false; }
  netMs = saved[0]; netN = saved[1]; nestedMs += Date.now() - t0;
  send(env.refused() ? { id: out.id, again: true } : out);
}
function drainNested() {
  if (inNested) return;
  let m;
  while ((m = receiveMessageOnPort(nestPort))) runNested(m.message);
}
// A read can reach nestPort after this thread stopped waiting: its request timed out here while the host still waited on it,
// so the call went on and ended. Idle, the thread has no wait loop to look at nestPort; this runs such a read then.
nestPort.on('message', runNested);
function fetchWait(req) {
  const id = ++fetchSeq, deadline = Date.now() + FETCH_WAIT_MS;
  fetchPort.postMessage(Object.assign({ id }, req));
  for (;;) {
    Atomics.store(flagArr, 0, 0);   // reset first, then look: a signal after this makes the wait below return at once
    let m;
    while ((m = receiveMessageOnPort(fetchPort))) {
      if (m.message && m.message.id === id) return m.message;   // an older answer that came after its timeout is dropped
    }
    drainNested();
    const left = deadline - Date.now();
    if (left <= 0) return { error: 'Timeout: ' + req.url.split('?')[0] };
    Atomics.wait(flagArr, 0, 0, left);
  }
}

const env = createGasEnv({ dataDir, appDir, serverFiles, cfg, hooks });
// config.json `props`: Script Properties to start with, set only while they don't exist yet (values that may not be in the
// public repo, like SHARE_<store>). `propsReplace`: the same, but it replaces a value that is there (to correct one).
const asProp = (v) => typeof v === 'string' ? v : JSON.stringify(v);
for (const [k, v] of Object.entries(cfg.props || {})) if (env.props.get(k) === null) env.props.set(k, asProp(v));
for (const [k, v] of Object.entries(cfg.propsReplace || {})) env.props.set(k, asProp(v));
env.props.sync();
const trigText = () => JSON.stringify(env.triggers());
const errText = (e) => String((e && e.message) || e).slice(0, 500);
// names google.script.run may not reach here (Apps Script would let anyone call them; they guard themselves anyway)
// left out of the off-site backup (vm/backup.mjs): keys, salts, the 전산 passwords and BGF session data
const SECRET_PROP = /(^|_)(PW|KEY|SALT|CODE)(_|$)|^BGF_|^DEV_PW/;
const GSR_DENY = new Set(['doGet', 'doPost', 'onOpen', 'onEdit', 'nightly', 'liveTick', 'setup', 'installNightlyTrigger', 'importThisMonth']);

function htmlOut(o) {
  if (o && typeof o.getContent === 'function' && o.metas) return { html: o.getContent(), title: o.title || '', metas: o.metas };
  if (o && typeof o.getContent === 'function') return { text: o.getContent(), mime: o.getMimeType ? o.getMimeType() : 'text/plain' };
  return { text: String(o === undefined ? '' : o), mime: 'text/plain' };
}

const run = (f, o = {}) => env.run(f, inNested ? Object.assign({ nested: true }, o) : o);
function send(out) {
  try { parentPort.postMessage(out); }
  catch (e) { parentPort.postMessage({ id: out.id, err: 'internal: answer not sendable: ' + errText(e), triggers: out.triggers, ms: out.ms }); }
}
parentPort.on('message', (job) => {
  if (job.type === 'close') { env.close(); parentPort.postMessage({ type: 'closed' }); return; }
  send(runJob(job));
  drainNested();   // a read handed over just as the request it was waiting behind ended
});
/** one call -> its answer message */
function runJob(job) {
  const out = { id: job.id };
  const t0 = Date.now();
  netMs = 0; netN = 0;
  try {
    if (job.type === 'post') {
      const o = run(ctx => ctx.doPost({ postData: { contents: job.body, type: 'text/plain', length: job.body.length }, parameter: {}, parameters: {}, contentLength: job.body.length }));
      out.text = o && typeof o.getContent === 'function' ? o.getContent() : String(o);
    } else if (job.type === 'get') {
      const params = job.params || {};
      const parameters = {}; for (const k of Object.keys(params)) parameters[k] = [params[k]];
      Object.assign(out, htmlOut(run(ctx => ctx.doGet({ parameter: params, parameters, queryString: job.query || '' }))));
    } else if (job.type === 'gsr') {
      const fn = String(job.fn || '');
      if (!/^[A-Za-z]\w*$/.test(fn) || fn.endsWith('_') || GSR_DENY.has(fn)) throw new Error('Script function not found: ' + fn);
      out.r = run(ctx => { if (typeof ctx[fn] !== 'function') throw new Error('Script function not found: ' + fn); return ctx[fn].apply(null, Array.isArray(job.args) ? job.args : []); });
      if (out.r === undefined) out.r = null;
    } else if (job.type === 'trigger') {
      out.r = run(ctx => ctx[job.fn]({ triggerUid: job.uid, authMode: 'FULL' }));
      if (out.r === undefined) out.r = null;
    } else if (job.type === 'ho') {   // 인수인계 of one store, from liveTick's list (Code.gs liveTick)
      out.r = run(ctx => !ctx.frozen_() && ctx.inStore_(ctx.storeById_(job.store), ctx.hoRefresh_));
    } else if (job.type === 'warm') {   // keep warm: run as a read (gas-env.mjs `nested` refuses any write, lock or BGF call)
      try { out.r = env.run(ctx => ctx.warm_(job.turn), { nested: true }); }
      catch (e) { if (!env.refused()) throw e; out.r = null; }   // a store still to be set up: the first real call does that
    } else if (job.type === 'backup') {   // vm/backup.mjs: every sheet of the main spreadsheet as vmDump gives it, props without secrets
      out.r = run(ctx => {
        const d = ctx.SpreadsheetApp.getActive();
        const props = ctx.PropertiesService.getScriptProperties().getProperties();
        for (const k of Object.keys(props)) if (SECRET_PROP.test(k)) delete props[k];
        const sheets = d.getSheets().map(sh => {
          const r = sh.getLastRow(), c = sh.getLastColumn();
          const o = { name: sh.getName(), maxRows: sh.getMaxRows(), maxCols: sh.getMaxColumns(), frozen: sh.getFrozenRows(), values: [], display: [], formats: [], formulas: [] };
          if (r > 0 && c > 0) {
            const rg = sh.getRange(1, 1, r, c);
            o.values = rg.getValues().map(row => row.map(v => (v instanceof Date ? { $d: v.getTime() } : v)));
            o.display = rg.getDisplayValues(); o.formats = rg.getNumberFormats();
            o.formulas = rg.getFormulas().map(row => (row.join('') ? row : null));
          }
          return o;
        });
        return { at: Date.now(), host: 'vm-backup', title: d.getName(), props, sheets };
      });
    } else if (job.type === 'admin') {   // the VM's command line (chwisik-api.mjs run '<expr>'), as the owner at the editor
      out.r = run(String(job.expr), { admin: true });
      if (out.r === undefined) out.r = null;
    } else throw new Error('internal: unknown job ' + job.type);
  } catch (e) {
    out.err = errText(e);
  }
  out.ms = Date.now() - t0;
  out.netMs = netMs; out.netN = netN;
  out.triggers = trigText();
  return out;
}
parentPort.postMessage({ type: 'ready', triggers: trigText() });
