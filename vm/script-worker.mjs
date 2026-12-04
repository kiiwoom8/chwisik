// The script thread of chwisik-api.mjs: holds the Apps Script stand-ins (gas-env.mjs) with Code.gs loaded and runs one
// server call at a time (the host queues them, like Apps Script's script lock). UrlFetchApp is synchronous here, as
// Code.gs expects (it writes LIVE_AT before it asks BGF, logs in, then reads with the cookie): the call is handed to the
// host over `fetchPort` and this thread waits on `flag` (Atomics.wait) until the host has the answer, so the host keeps
// serving HTTP meanwhile. Node 18+ standard library only.
import { parentPort, workerData, receiveMessageOnPort } from 'node:worker_threads';
import { createGasEnv } from './gas-env.mjs';

const { dataDir, appDir, serverFiles, cfg, fetchPort, flag } = workerData;
const flagArr = new Int32Array(flag);
const FETCH_WAIT_MS = cfg.fetchWaitMs || 40000;
let fetchSeq = 0;

const hooks = {
  fetch(req) {
    const id = ++fetchSeq;
    Atomics.store(flagArr, 0, 0);
    fetchPort.postMessage(Object.assign({ id }, req));
    const deadline = Date.now() + FETCH_WAIT_MS;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) return { error: 'Timeout: ' + req.url.split('?')[0] };
      Atomics.wait(flagArr, 0, 0, left);
      let m;
      while ((m = receiveMessageOnPort(fetchPort))) {
        if (m.message && m.message.id === id) return m.message;   // an older answer that came after its timeout is dropped
      }
      Atomics.store(flagArr, 0, 0);
    }
  },
  mail(m) { parentPort.postMessage({ type: 'mail', mail: m }); },
  log(...a) { parentPort.postMessage({ type: 'log', text: a.map(String).join(' ').slice(0, 300) }); }
};

const env = createGasEnv({ dataDir, appDir, serverFiles, cfg, hooks });
const trigText = () => JSON.stringify(env.triggers());
const errText = (e) => String((e && e.message) || e).slice(0, 500);
// names google.script.run may not reach here (Apps Script would let anyone call them; they guard themselves anyway)
const GSR_DENY = new Set(['doGet', 'doPost', 'onOpen', 'onEdit', 'nightly', 'liveTick', 'setup', 'installNightlyTrigger', 'importThisMonth']);

function htmlOut(o) {
  if (o && typeof o.getContent === 'function' && o.metas) return { html: o.getContent(), title: o.title || '', metas: o.metas };
  if (o && typeof o.getContent === 'function') return { text: o.getContent(), mime: o.getMimeType ? o.getMimeType() : 'text/plain' };
  return { text: String(o === undefined ? '' : o), mime: 'text/plain' };
}

parentPort.on('message', (job) => {
  if (job.type === 'close') { env.close(); parentPort.postMessage({ type: 'closed' }); return; }
  const out = { id: job.id };
  const t0 = Date.now();
  try {
    if (job.type === 'post') {
      const o = env.run(ctx => ctx.doPost({ postData: { contents: job.body, type: 'text/plain', length: job.body.length }, parameter: {}, parameters: {}, contentLength: job.body.length }));
      out.text = o && typeof o.getContent === 'function' ? o.getContent() : String(o);
    } else if (job.type === 'get') {
      const params = job.params || {};
      const parameters = {}; for (const k of Object.keys(params)) parameters[k] = [params[k]];
      Object.assign(out, htmlOut(env.run(ctx => ctx.doGet({ parameter: params, parameters, queryString: job.query || '' }))));
    } else if (job.type === 'gsr') {
      const fn = String(job.fn || '');
      if (!/^[A-Za-z]\w*$/.test(fn) || fn.endsWith('_') || GSR_DENY.has(fn)) throw new Error('Script function not found: ' + fn);
      out.r = env.run(ctx => { if (typeof ctx[fn] !== 'function') throw new Error('Script function not found: ' + fn); return ctx[fn].apply(null, Array.isArray(job.args) ? job.args : []); });
      if (out.r === undefined) out.r = null;
    } else if (job.type === 'trigger') {
      out.r = env.run(ctx => ctx[job.fn]({ triggerUid: job.uid, authMode: 'FULL' }));
      if (out.r === undefined) out.r = null;
    } else if (job.type === 'admin') {   // the VM's command line (chwisik-api.mjs run '<expr>'), as the owner at the editor
      out.r = env.run(String(job.expr), { admin: true });
      if (out.r === undefined) out.r = null;
    } else throw new Error('internal: unknown job ' + job.type);
  } catch (e) {
    out.err = errText(e);
  }
  out.ms = Date.now() - t0;
  out.triggers = trigText();
  try { parentPort.postMessage(out); }
  catch (e) { parentPort.postMessage({ id: job.id, err: 'internal: answer not sendable: ' + errText(e), triggers: out.triggers, ms: out.ms }); }
});
parentPort.postMessage({ type: 'ready', triggers: trigText() });
