#!/usr/bin/env node
// chwisik's server on the Oracle VM (docs/DEVNOTES.md → The VM): POST /api answers exactly like the Apps Script web app
// (Code.gs doPost), GET /exec like its doGet (old 허용 mail links, the ?stay=1 page), from the same files run in the
// script thread (script-worker.mjs, gas-env.mjs) over durable stores in <data>. Listens on 127.0.0.1:8793; Caddy
// (Caddyfile.chwisik) gives it https://chwisik-132-145-120-208.sslip.io. Node 18+ standard library only.
//
// Modes, from <data>/mode at start (restart to change): `local` serves from the stores; anything else is `proxy`:
// every POST is forwarded unchanged to Apps Script (config `upstream`) and GET /exec redirects there, so clients can
// use this address before the data moves (tools/vm_move.py moves it).
// 사진첩 (local mode): POST /api/photo takes a picture, GET /photo/<store>/<id>/t|m|f serves it through a signed link.
// The host also runs the time triggers the server code made (ScriptApp stand-in: nightly 00:01 KST, liveTick every
// 5 min), sends MailApp's mails (smtp.mjs; none without config smtp) and mails the owner when a trigger run fails.
//   node chwisik-api.mjs                 the service
//   node chwisik-api.mjs run '<expr>'    one execution as the owner (adminOnly_ passes), service stopped; prints JSON
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { Worker, MessageChannel } from 'node:worker_threads';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { sendMail } from './smtp.mjs';
import { formatDate } from './gas-env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const E = process.env;
export const CFG = {
  port: Number(E.CHWISIK_API_PORT || 8793),
  host: E.CHWISIK_API_HOST || '127.0.0.1',
  config: E.CHWISIK_API_CONFIG || '/etc/chwisik-api/config.json',
  data: E.CHWISIK_API_DATA || '/var/lib/chwisik-api',
  serverDir: E.CHWISIK_API_SERVER || path.join(HERE, 'server'),
  appDir: E.CHWISIK_API_APP || path.join(HERE, 'app'),
  bodyMax: 2 * 1024 * 1024,
  jobMaxMs: 6 * 60 * 1000,      // a call still running after this: the script thread is replaced (Apps Script: 6 min)
  rateBurst: 240, ratePerSec: 20
};
const STAFF_URL = 'https://kiiwoom8.github.io/chwisik/';
const log = (...a) => console.log(new Date().toISOString(), ...a);
const errText = (e) => String((e && e.message) || e).slice(0, 300).replace(/\s+/g, ' ');

function readJson(file, dflt) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return dflt; } }
function serverFiles(dir) { return ['Code.gs', 'Oct2026.gs'].map(f => path.join(dir, f)).filter(f => fs.existsSync(f)); }

// ---- outgoing requests (UrlFetchApp for the script thread; the proxy mode)
function request(url, { method = 'GET', headers = {}, body = null, follow = true, timeoutMs = 30000 } = {}, hops = 0) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch (e) { resolve({ error: 'bad url' }); return; }
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request(u, { method, headers: Object.assign({ 'User-Agent': 'Mozilla/5.0 (chwisik server)' }, headers), timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const code = res.statusCode;
        if (follow && [301, 302, 303, 307, 308].includes(code) && res.headers.location && hops < 6) {
          const next = new URL(res.headers.location, u).toString();
          const keep = code === 307 || code === 308;
          request(next, { method: keep ? method : 'GET', headers: keep ? headers : {}, body: keep ? body : null, follow, timeoutMs }, hops + 1).then(resolve);
          return;
        }
        resolve({ code, headers: res.headers, body: Buffer.concat(chunks) });
      });
      res.on('error', e => resolve({ error: errText(e) }));
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', e => resolve({ error: errText(e) }));
    if (body) req.write(body);
    req.end();
  });
}

// ---- the script thread and its queue
// One call runs at a time and a BGF read holds the thread while it waits for BGF (UrlFetchApp is synchronous), so a person's
// call (getMonth, getBoot, a tag) queued behind refreshNow / liveTick used to wait the whole read. A background call now
// goes after the people's calls; BG_MAX_WAIT_MS keeps it from waiting for ever (and the oldest call, bg or not, goes first then).
const BG_MAX_WAIT_MS = 20000;
const BG_FNS = new Set(['refreshNow']);
// Reads: while the script thread waits on BGF they run at once in its second context (script-worker.mjs drainNested), so
// opening the page does not wait for a BGF read. One that would change something after all (store setup, an old sheet's
// new columns, gas-env.mjs refuse) is sent back and runs right after the BGF call. Writes (setTag, saveShift, ...) stay one at a time.
const NEST_FNS = new Set(['getBoot', 'getInit', 'getMonth', 'getPage', 'getAccounts', 'getHandover', 'getShare', 'getPhotos']);   // getHandover: the kept list (hoRefresh_ keeps it current); one that needs BGF is refused and runs after
const BG_TRIGGERS = new Set(['liveTick', 'nightly']);
// keep warm (config warmMs, 0 = off): while nothing is running or waiting, a read-only call reads what the next page start
// reads (Code.gs warm_), one store in turn, so the month is built and the memory is in use before somebody opens the page
const WARM_MS = 30000;
class Script {
  constructor(cfg) {
    this.cfg = cfg; this.queue = []; this.busy = null; this.nested = null; this.fetching = 0; this.worker = null; this.triggers = []; this.ready = false; this.closing = false;
    this.onMail = () => {};
    this.start();
  }
  start() {
    const gen = this.gen = (this.gen || 0) + 1;   // a request of a thread that was replaced must not count for the new one
    const { port1, port2 } = new MessageChannel(), nest = new MessageChannel();
    const flag = new SharedArrayBuffer(4), flagArr = new Int32Array(flag);
    this.worker = new Worker(path.join(HERE, 'script-worker.mjs'), {
      workerData: {
        dataDir: CFG.data, appDir: CFG.appDir, serverFiles: serverFiles(CFG.serverDir), fetchPort: port1, nestPort: nest.port1, flag,
        cfg: { ownerEmail: this.cfg.ownerEmail || '', execUrl: this.cfg.execUrl || '', apiUrl: this.cfg.apiUrl || '', photoKey: this.cfg.photoKey || '', props: this.cfg.props || null, propsReplace: this.cfg.propsReplace || null, fetchHosts: this.cfg.fetchHosts, allowHttp: !!this.cfg.allowHttp }
      },
      transferList: [port1, nest.port1],
      resourceLimits: { maxOldGenerationSizeMb: this.cfg.workerHeapMb || 160 }
    });
    this.nestPort = nest.port2; this.flagArr = flagArr;
    port2.on('message', async (req) => {
      this.fetching++; this.pump();   // the thread now waits on this request: a read may run meanwhile
      let url = req.url;   // cfg.rewrite: tests only (vm/test.mjs sends BGF to a fake)
      for (const [from, to] of Object.entries(this.cfg.rewrite || {})) if (url.startsWith(from)) url = to + url.slice(from.length);
      const r = await request(url, { method: req.method, headers: req.headers, body: req.body ? Buffer.from(req.body, 'base64') : null, follow: req.follow });
      const msg = r.error ? { id: req.id, error: r.error } : { id: req.id, code: r.code, headers: r.headers, body: r.body.toString('base64') };
      if (this.gen === gen) this.fetching = Math.max(0, this.fetching - 1);
      port2.postMessage(msg);
      Atomics.store(flagArr, 0, 1);
      Atomics.notify(flagArr, 0);
    });
    this.port2 = port2;
    this.ready = false;
    this.worker.on('message', (m) => {
      if (m.type === 'ready') { this.triggers = JSON.parse(m.triggers); this.ready = true; this.pump(); return; }
      if (m.type === 'mail') { this.onMail(m.mail); return; }
      if (m.type === 'log') { log('script:', m.text); return; }
      if (m.type === 'closed') { this._closed && this._closed(); return; }
      const nn = this.nested;
      if (nn && nn.job.id === m.id) {
        clearTimeout(nn.timer);
        this.nested = null;
        if (m.again) {   // it wanted to write or to ask BGF (gas-env.mjs refuse): it runs next, on its own
          log('read', nn.job.fn || nn.job.type, 'sent back to the queue: it needs a write or BGF');
          nn.job.nest = false; this.queue.unshift(nn);
        } else nn.resolve(m);
        this.pump();
        return;
      }
      const b = this.busy;
      if (!b || b.job.id !== m.id) return;
      clearTimeout(b.timer);
      this.busy = null;
      if (m.triggers) { try { this.triggers = JSON.parse(m.triggers); } catch (e) { /* keep */ } }
      b.resolve(m);
      this.pump();
    });
    this.worker.on('error', (e) => log('script thread error:', errText(e)));
    this.worker.on('exit', (code) => {
      const b = this.busy, nn = this.nested;
      this.busy = null; this.nested = null; this.fetching = 0; this.ready = false;
      if (nn) clearTimeout(nn.timer);
      if (nn) nn.resolve({ id: nn.job.id, err: '서버가 잠시 멈췄어요. 다시 해 주세요.' });
      if (b) { clearTimeout(b.timer); b.resolve({ id: b.job.id, err: '서버가 잠시 멈췄어요. 다시 해 주세요.' }); }
      try { this.port2.close(); } catch (e) { /* gone */ }
      if (this.closing) { this.drain(); return; }
      log('script thread exited (' + code + '): starting again');
      setTimeout(() => (this.closing ? this.drain() : this.start()), 500);
    });
  }
  /** resolves with the worker's answer ({err} on failure). job.bg = background work (the live BGF read of refreshNow /
   *  liveTick, nightly): it waits behind every other queued call, but at most BG_MAX_WAIT_MS (below). */
  call(job) {
    return new Promise((resolve) => {
      job.id = (this.seq = (this.seq || 0) + 1);
      this.queue.push({ job, resolve, at: Date.now() });
      this.pump();
    });
  }
  /** the next call: the oldest one a person waits for; a background one only when none is queued or it has waited long */
  next() {
    const q = this.queue, now = Date.now();
    const old = q.findIndex(e => now - e.at > BG_MAX_WAIT_MS);
    if (old >= 0) return q.splice(old, 1)[0];
    const i = q.findIndex(e => !e.job.bg);
    return q.splice(i >= 0 ? i : 0, 1)[0];
  }
  /** hands the first queued read to the thread while it waits on BGF (see NEST_FNS); true when it did */
  nest() {
    if (!this.busy || !this.fetching || this.nested || !this.ready) return false;
    const i = this.queue.findIndex(e => e.job.nest);
    if (i < 0) return false;
    const e = this.nested = this.queue.splice(i, 1)[0];
    e.job.started = Date.now();
    e.timer = setTimeout(() => { log('read', e.job.fn || '', 'ran past', CFG.jobMaxMs, 'ms beside a BGF call: replacing the script thread'); this.worker.terminate(); }, CFG.jobMaxMs);
    this.nestPort.postMessage(e.job);
    Atomics.store(this.flagArr, 0, 1);   // wakes the thread out of its wait; it looks at nestPort and at its request's answer
    Atomics.notify(this.flagArr, 0);
    return true;
  }
  pump() {
    if (this.busy) { this.nest(); return; }
    if (!this.queue.length || !this.ready) return;
    const b = this.busy = this.next();
    b.job.started = Date.now();   // /api/stats: how long the call waited in the queue
    b.timer = setTimeout(() => { log('call', b.job.type, b.job.fn || '', 'ran past', CFG.jobMaxMs, 'ms: replacing the script thread'); this.worker.terminate(); }, CFG.jobMaxMs);
    this.worker.postMessage(b.job);
  }
  /** at a stop: the calls still waiting are told so instead of hanging until the process is gone */
  drain() { for (const e of this.queue.splice(0)) e.resolve({ id: e.job.id, err: '서버가 재시작 중이에요. 잠시 후 다시 해 주세요.' }); }
  close() {
    this.closing = true;
    return new Promise((res) => {
      const end = () => { this.drain(); res(); };
      const finish = () => { const t = setTimeout(end, 15000); this._closed = () => { clearTimeout(t); this.worker.terminate().then(end); }; this.worker.postMessage({ type: 'close' }); };
      const wait = () => (this.busy || this.nested ? setTimeout(wait, 100) : finish());
      wait();
    });
  }
}

// ---- the triggers (ScriptApp stand-in): run here at their times, one at a time through the queue
class Scheduler {
  constructor(script, file, onFail, now) { this.script = script; this.file = file; this.onFail = onFail; this.state = readJson(file, {}); this.running = new Set(); this.hoWaiting = new Set(); this.now = now || Date.now; }
  save() { try { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.state)); fs.renameSync(this.file + '.tmp', this.file); } catch (e) { log('scheduler state not saved:', errText(e)); } }
  tick() {
    const now = this.now(), day = formatDate(new Date(now), 'Asia/Seoul', 'yyyy-MM-dd'), hm = formatDate(new Date(now), 'Asia/Seoul', 'HH:mm');
    const mins = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
    for (const t of this.script.triggers || []) {
      if (this.running.has(t.uid)) continue;
      const st = this.state[t.uid] = this.state[t.uid] || {};
      let due = false;
      if (t.kind === 'minutes') {
        if (!st.last) { st.last = now; this.save(); }   // first seen: the first run one period from now
        due = now - st.last >= t.every * 60000;
      } else if (t.kind === 'daily') {
        const at = t.hour * 60 + t.minute;
        if (!st.day) { st.day = mins >= at ? day : ''; this.save(); }   // first seen after today's time: from tomorrow
        due = mins >= at && st.day !== day;
      }
      if (!due) continue;
      if (t.kind === 'daily') st.day = day; else st.last = now;
      this.save();
      this.running.add(t.uid);
      const t0 = Date.now(), job = { type: 'trigger', fn: t.fn, uid: t.uid, bg: BG_TRIGGERS.has(t.fn) };
      this.script.call(job).then((m) => {
        this.running.delete(t.uid);
        timeFn('trigger:' + t.fn, t0, job, !m.err, m);
        log('trigger', t.fn, m.err ? 'FAILED: ' + m.err : 'ok', Date.now() - t0, 'ms');
        if (m.err) this.onFail(t.fn, m.err);
        if (t.fn === 'liveTick' && Array.isArray(m.r)) for (const id of m.r) this.hoRefresh(String(id));   // Code.gs liveTick
      });
    }
    // forget the state of triggers that are gone
    const live = new Set((this.script.triggers || []).map(t => t.uid));
    let gone = false;
    for (const k of Object.keys(this.state)) if (!live.has(k)) { delete this.state[k]; gone = true; }
    if (gone) this.save();
  }
  /** one store's 인수인계 list, its own background call: a person's tap waits for one BGF read at most, not every store's */
  hoRefresh(store) {
    if (this.hoWaiting.has(store) || this.script.closing) return;
    this.hoWaiting.add(store);
    const t0 = Date.now(), job = { type: 'ho', fn: 'hoRefresh', store, bg: true };
    this.script.call(job).then((m) => {
      this.hoWaiting.delete(store);
      timeFn('trigger:hoRefresh', t0, job, !m.err, m);
      if (m.err) log('hoRefresh', store, 'FAILED:', m.err);
    });
  }
}

// ---- mail: Gmail SMTP when the config has smtp {user, pass}; else the relay: the old Apps Script web app (config
// upstream) sends it as the owner, to the owner (Code.gs VM_FNS_.vmMail; every mail Code.gs sends goes to the owner),
// signed with config mailRelay (= MAIL_KEY there, tools/vm_move.py mailkey).
export function relaySig(key, at, subject, body) { return createHmac('sha256', key).update(at + '|' + subject + '|' + body, 'utf8').digest('base64url'); }
function relayMail(cfg, m) {
  const at = Date.now(), subject = String(m.subject || '').slice(0, 250), body = String(m.body || '').slice(0, 20000);
  const payload = JSON.stringify({ fn: 'vmMail', args: [at, relaySig(cfg.mailRelay, at, subject, body), subject, body] });
  return request(cfg.upstream, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: Buffer.from(payload, 'utf8'), timeoutMs: 60000 })
    .then((r) => {
      if (r.error || r.code !== 200) throw new Error('relay: ' + (r.error || 'HTTP ' + r.code));
      let j = null;
      try { j = JSON.parse(r.body.toString('utf8')); } catch (e) { throw new Error('relay: not JSON'); }
      if (!j.ok) throw new Error('relay: ' + j.err);
    });
}
class Mailer {
  constructor(cfg) { this.cfg = cfg; this.q = []; this.busy = false; this.sent = 0; this.failed = 0; }
  get way() { const s = this.cfg.smtp; return s && s.user && s.pass ? 'smtp' : this.cfg.mailRelay && this.cfg.upstream ? 'relay' : ''; }
  send(m) {
    if (!this.way) { log('mail not sent (no smtp or mailRelay in the config):', m.subject.slice(0, 80)); return; }
    this.q.push(Object.assign({ tries: 0 }, m));
    this.pump();
  }
  pump() {
    if (this.busy || !this.q.length) return;
    this.busy = true;
    const m = this.q.shift(), s = this.cfg.smtp;
    (this.way === 'smtp' ? sendMail({ user: s.user, pass: s.pass, from: s.user, to: m.to || this.cfg.ownerEmail, subject: m.subject, text: m.body }) : relayMail(this.cfg, m))
      .then(() => { this.sent++; log('mail sent:', m.subject.slice(0, 80)); })
      .catch((e) => {
        this.failed++;
        log('mail failed:', errText(e));
        if (++m.tries < 3) setTimeout(() => { this.q.push(m); this.pump(); }, 60000 * m.tries);
      })
      .finally(() => { this.busy = false; this.pump(); });
  }
}

// ---- 사진첩: the image files (docs/DEVNOTES.md → 사진첩). The script keeps the rows (Code.gs addPhoto, getPhotos, ...), the
// bytes never go through it: <data>/photos/<store>/<id>.<jpg|png|webp|pdf> + <id>.t.jpg + <id>.m.jpg (1600 px, made by the
// phone; small and older pictures have none; a PDF's two are its page 1). <data>/photos/.key (made once, never
// backed up or answered) signs the upload for addPhoto and the view links getPhotos hands out.
const PHOTO = { orig: 5 * 1024 * 1024, thumb: 300 * 1024, mid: 1024 * 1024, body: 6.5 * 1024 * 1024, header: 4096, atOnce: 4, readMs: 180000 };
const PHOTO_ID = /^[0-9a-f]{32}$/, PHOTO_STORE = /^[A-Za-z0-9-]{1,40}$/;
const PHOTO_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
const PHOTO_BAD = '올리기 요청이 이상해요.', PHOTO_BIG = '사진이 너무 커요 (5MB까지).', PDF_BIG = 'PDF가 너무 커요 (5MB까지).';
const photoDir = () => path.join(CFG.data, 'photos');
const photoSign = (key, msg) => createHmac('sha256', key).update(msg, 'utf8').digest('base64url');

/** the signing key in <dir>/.key, made on the first start; also drops half-written uploads left by a stop */
function photoKey(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sweep = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.name.endsWith('.tmp')) fs.rmSync(path.join(d, e.name), { force: true }); else if (d === dir && e.isDirectory()) sweep(path.join(d, e.name)); };
  sweep(dir);   // photos/ and each store's folder
  const file = path.join(dir, '.key');
  try {
    const k = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(k)) return k;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const k = randomBytes(32).toString('hex');
  fs.writeFileSync(file + '.tmp', k, { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  return k;
}

/** 'jpg' | 'png' | 'webp' from the first bytes, else '' (what the phone says the file is doesn't count) */
function imageExt(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}

/** the uploaded file itself may also be a PDF (the thumbnail and the mid never) */
const isPdf = (b) => b.length > 7 && b.toString('latin1', 0, 5) === '%PDF-';

/**
 * One upload: a JSON header line {store, dev, member, token, id, t, w, h, thumb: <bytes>, mid: <bytes, may be absent>, pg: <a PDF's page count>},
 * then the thumbnail (jpeg), then the picture, then the mid-size copy (jpeg). The mid comes last so that bytes a server
 * doesn't know about trail the picture and don't hide it. The files wait as .tmp until the script has accepted the row
 * (it checks the account, the name and the store); the same id again is a retry and only fills in a file that is
 * missing. With midOnly: true the body is the header and the mid of a picture already there. -> the /api answer
 */
async function photoUpload(buf, script, key) {
  const fail = (err) => ({ ok: false, err });
  const nl = buf.indexOf(10);
  if (nl < 2 || nl > PHOTO.header) return fail(PHOTO_BAD);
  let h;
  try { h = JSON.parse(buf.toString('utf8', 0, nl)); } catch (e) { return fail(PHOTO_BAD); }
  if (!h || typeof h.store !== 'string' || !PHOTO_STORE.test(h.store) || typeof h.id !== 'string' || !PHOTO_ID.test(h.id)) return fail(PHOTO_BAD);
  if (h.midOnly === true) return photoMid(h, buf.subarray(nl + 1), script, key);
  const midLen = h.mid === undefined ? 0 : h.mid;
  if (!Number.isInteger(midLen) || midLen < 0 ||
    !Number.isInteger(h.thumb) || h.thumb < 1 || !Number.isInteger(h.w) || !Number.isInteger(h.h)) return fail(PHOTO_BAD);
  let thumb = buf.subarray(nl + 1, nl + 1 + h.thumb), orig = buf.subarray(nl + 1 + h.thumb, buf.length - midLen), mid = buf.subarray(buf.length - midLen);
  if (thumb.length !== h.thumb || buf.length - nl - 1 - h.thumb <= midLen) return fail(PHOTO_BAD);
  if (!midLen) mid = null;
  const x = imageExt(orig) || (isPdf(orig) ? 'pdf' : '');
  if (thumb.length > PHOTO.thumb || orig.length > PHOTO.orig || (mid && mid.length > PHOTO.mid)) return fail(x === 'pdf' && orig.length > PHOTO.orig ? PDF_BIG : PHOTO_BIG);
  if (!x || imageExt(thumb) !== 'jpg' || (mid && imageExt(mid) !== 'jpg')) return fail('jpg · png · webp 사진이나 PDF만 올릴 수 있어요.');
  const pg = h.pg === undefined ? 0 : h.pg;
  if (h.pg !== undefined && !(x === 'pdf' && Number.isInteger(pg) && pg >= 1 && pg <= 1000)) return fail(PHOTO_BAD);

  const dir = photoDir(), part = path.join(dir, randomBytes(12).toString('hex'));
  const tmpOrig = part + '.f.tmp', tmpThumb = part + '.t.tmp', tmpMid = part + '.m.tmp';
  try {
    await fs.promises.writeFile(tmpOrig, orig, { mode: 0o600 });
    await fs.promises.writeFile(tmpThumb, thumb, { mode: 0o600 });
    if (mid) await fs.promises.writeFile(tmpMid, mid, { mode: 0o600 });
    const meta = { id: h.id, t: String(h.t || ''), w: h.w, h: h.h, n: orig.length, x, pg: pg || undefined };
    buf = thumb = orig = mid = null;   // the call below may wait behind a BGF read: 4 uploads of 6 MB must not stay in memory
    const sig = photoSign(key, ['add', h.store, meta.id, meta.w, meta.h, meta.n, pg ? 'pdf:' + pg : x].join('|'));
    const body = JSON.stringify({ fn: 'addPhoto', args: [meta, sig, String(h.member || ''), String(h.token || '')], store: h.store, dev: String(h.dev || '') });
    const ts = Date.now(), job = { type: 'post', fn: 'addPhoto', body }, m = await script.call(job);
    timeFn('addPhoto', ts, job, !m.err && typeof m.text === 'string' && m.text.startsWith('{"ok":true'), m);
    if (m.err) return fail(m.err);
    const out = JSON.parse(m.text);
    if (!out.ok) return out;   // [접근] / [비밀번호] / the script's own refusals, as they are
    const r = out.r, sdir = path.join(dir, h.store);
    await fs.promises.mkdir(sdir, { recursive: true, mode: 0o700 });
    const place = async (tmp, name) => {
      const to = path.join(sdir, name);
      if (r.dup && fs.existsSync(to)) return;
      await fs.promises.rename(tmp, to);
    };
    if (!r.dup || r.photo.x === x) await place(tmpOrig, h.id + '.' + x);
    await place(tmpThumb, h.id + '.t.jpg');
    // a retry fills it in too, but only for who may change the picture: every name in the store can see its id
    if (midLen && (!r.dup || (r.photo.ed && r.photo.n === meta.n))) await place(tmpMid, h.id + '.m.jpg');
    for (const id of r.purge || []) {
      if (!PHOTO_ID.test(id)) continue;
      for (const end of ['.t.jpg', '.m.jpg', '.jpg', '.png', '.webp', '.pdf']) await fs.promises.rm(path.join(sdir, id + end), { force: true });
    }
    r.photo.m = fs.existsSync(path.join(sdir, h.id + '.m.jpg'));   // the script answered before the files were placed
    return { ok: true, r: { photo: r.photo } };
  } finally {
    await fs.promises.rm(tmpOrig, { force: true });
    await fs.promises.rm(tmpThumb, { force: true });
    await fs.promises.rm(tmpMid, { force: true });
  }
}

/** The mid-size copy of a picture uploaded without one: the script says whether this name may; only a missing file is
 *  written, the picture itself is never touched. */
async function photoMid(h, mid, script, key) {
  const fail = (err) => ({ ok: false, err });
  if (mid.length > PHOTO.mid) return fail(PHOTO_BIG);
  if (h.mid !== mid.length || imageExt(mid) !== 'jpg') return fail(PHOTO_BAD);
  const dir = photoDir(), tmp = path.join(dir, randomBytes(12).toString('hex') + '.m.tmp');
  try {
    await fs.promises.writeFile(tmp, mid, { mode: 0o600 });
    const sig = photoSign(key, ['mid', h.store, h.id, mid.length].join('|'));
    const body = JSON.stringify({ fn: 'midPhoto', args: [h.id, mid.length, sig, String(h.member || ''), String(h.token || '')], store: h.store, dev: String(h.dev || '') });
    const ts = Date.now(), job = { type: 'post', fn: 'midPhoto', body }, m = await script.call(job);
    timeFn('midPhoto', ts, job, !m.err && typeof m.text === 'string' && m.text.startsWith('{"ok":true'), m);
    if (m.err) return fail(m.err);
    const out = JSON.parse(m.text);
    if (!out.ok) return out;
    const sdir = path.join(dir, h.store), to = path.join(sdir, h.id + '.m.jpg');
    await fs.promises.mkdir(sdir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(to)) await fs.promises.rename(tmp, to);
    return { ok: true, r: { id: h.id } };
  } finally {
    await fs.promises.rm(tmp, { force: true });
  }
}

/** the link's signature (getPhotos made it) is good and not expired */
function photoLinkOk(key, store, id, params) {
  const e = params.get('e') || '', s = Buffer.from(params.get('s') || '');
  if (!key || !/^\d{10,16}$/.test(e) || Number(e) <= Date.now()) return false;
  const want = Buffer.from(photoSign(key, ['get', store, id, e].join('|')).slice(0, 32));
  return s.length === want.length && timingSafeEqual(s, want);
}

/** GET /photo/<store>/<id>/t|m|f, the signature already checked; &dl=1&n=<title> saves it under that name */
async function photoFile(req, res, store, id, kind, params) {
  const base = path.join(photoDir(), store, id);
  let file = '', ext = 'jpg', size = 0;
  for (const x of kind === 'f' ? Object.keys(PHOTO_TYPE) : ['jpg']) {
    const f = base + (kind === 'f' ? '.' + x : '.' + kind + '.jpg');
    try { size = (await fs.promises.stat(f)).size; file = f; ext = x; break; } catch (e) { /* not this one */ }
  }
  if (!file) { send(res, 404, JSON.stringify({ ok: false, err: 'not found' })); return; }
  const headers = Object.assign({ 'Content-Type': PHOTO_TYPE[ext], 'Content-Length': size, 'Cache-Control': 'private, max-age=43200, immutable', 'X-Content-Type-Options': 'nosniff' }, CORS);
  if (params.get('dl') !== '1') {   // a picture never changes under its id: a phone that has it gets 304
    headers.ETag = '"' + id + '-' + kind + '-' + size + '"';
    if (String(req.headers['if-none-match'] || '').split(',').some(t => t.trim().replace(/^W\//, '') === headers.ETag)) {
      delete headers['Content-Type']; delete headers['Content-Length'];
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }
  if (params.get('dl') === '1') {
    const title = (params.get('n') || '').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ').trim();
    const name = Array.from(title).slice(0, 60).join('') || (ext === 'pdf' ? '문서' : '사진');   // by characters: half an emoji can't be encoded
    const enc = encodeURIComponent(name + '.' + ext).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    headers['Content-Disposition'] = 'attachment; filename="' + (ext === 'pdf' ? 'document.' : 'photo.') + ext + '"; filename*=UTF-8\'\'' + enc;
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  pipeline(fs.createReadStream(file), res, () => { /* the phone went away */ });
}

// ---- HTTP
const GSR_POLYFILL = '<script>(function(){var api=location.pathname.replace(/\\/exec$/,"")+"/gsr";' +
  'function runner(ok,fail){var o={withSuccessHandler:function(f){return runner(f,fail)},withFailureHandler:function(f){return runner(ok,f)},withUserObject:function(){return p}};' +
  'var p=new Proxy(o,{get:function(t,k){if(k in t)return t[k];return function(){var a=[].slice.call(arguments);' +
  'fetch(api,{method:"POST",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({fn:String(k),args:a})})' +
  '.then(function(r){return r.json()}).then(function(j){if(j.ok){ok&&ok(j.r)}else{fail&&fail(new Error(j.err))}},function(e){fail&&fail(e)})}}});return p}' +
  'window.google={script:{run:runner(null,null),url:{getLocation:function(cb){var q={},qs={};new URLSearchParams(location.search).forEach(function(v,k){q[k]=v;(qs[k]=qs[k]||[]).push(v)});cb({parameter:q,parameters:qs,hash:location.hash.slice(1)})}},host:{close:function(){},setHeight:function(){}}}}})();</script>';

/* getPage (the app asks whether the page changed) is answered here, never queued: the file, its hash and the answer are
 * kept until Index.html changes. The same answer as Code.gs getPage through doPost (vm/test.mjs compares them). */
let PAGE = null;
function pageAnswer(knownHash) {
  const file = path.join(CFG.appDir, 'Index.html'), st = fs.statSync(file);
  if (!PAGE || PAGE.mtime !== st.mtimeMs || PAGE.size !== st.size) {
    const html = fs.readFileSync(file, 'utf8'), hash = createHash('md5').update(html, 'utf8').digest('base64url');
    PAGE = { mtime: st.mtimeMs, size: st.size, hash, full: JSON.stringify({ ok: true, r: { hash, html } }) };
  }
  return String(knownHash || '') === PAGE.hash ? '{"ok":true,"r":null}' : PAGE.full;
}
/** the answer for a getPage body, else null (any other call; a file that can't be read: the script answers it) */
function getPageFast(body) {
  try {
    const q = JSON.parse(body);
    return q && q.fn === 'getPage' ? pageAnswer(Array.isArray(q.args) ? q.args[0] : '') : null;
  } catch (e) { return null; }
}

function pageHtml(o) {
  const esc = s => String(s).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';');
  const head = '<meta charset="utf-8">' + (o.title ? '<title>' + esc(o.title) + '</title>' : '') +
    (o.metas || []).map(([n, c]) => '<meta name="' + esc(n) + '" content="' + esc(c) + '">').join('') + GSR_POLYFILL;
  const html = String(o.html || '');
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, m => m + head);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, m => m + '<head>' + head + '</head>');
  return '<!DOCTYPE html><html><head>' + head + '</head><body>' + html.replace(/^<!DOCTYPE html>/i, '') + '</body></html>';
}

/* /api/stats `fns`, since the service started: per API function (a POST /api call's fn) and per trigger ('trigger:<fn>'):
 * n, avgMs / maxMs from arrival to answer, waitMs = the average part of that spent waiting in the queue behind other
 * calls (one call runs at a time), slow = calls over 5 s; all of accepted calls only (ok: the answer was {"ok":true…},
 * so a made-up name or a call without a device key never makes an entry); err = refused or failed calls of a name
 * that has one. Names only, no arguments. */
const FN_TIMES = new Map();
const RECENT_MS = 20 * 60000, RECENT = [];   // the last 20 minutes of calls, so a slow hour shows up without the service's whole age averaged in
const RAN = [];   // {name, from, to}: when each call held the script thread (started .. answered), the last 20 minutes; a call that waited over BLOCKED_MS gets the names of those that ran meanwhile (blockedBy)
const BLOCKED_MS = 1000;
function timeFn(name, ts, job, ok, m) {
  name = String(name || '');
  if (!/^[A-Za-z_][\w:]{0,48}$/.test(name)) return;
  let t = FN_TIMES.get(name);
  if (!ok) { if (t) t.err++; return; }
  if (!t) { if (FN_TIMES.size >= 80) return; FN_TIMES.set(name, t = { n: 0, ms: 0, max: 0, wait: 0, net: 0, slow: 0, err: 0 }); }
  const now = Date.now(), ms = now - ts, from = job && job.started || now, wait = Math.max(0, Math.min(ms, from - ts)), net = Math.max(0, Number(m && m.netMs) || 0);
  t.n++; t.ms += ms; t.wait += wait; t.net += net;
  const r = { at: now, name, ms, wait, net, n: Math.max(0, Number(m && m.netN) || 0) };
  if (wait > BLOCKED_MS) r.blockedBy = [...new Set(RAN.filter(x => x.from < from && x.to > ts).map(x => x.name))].slice(0, 5);
  RECENT.push(r);
  if (!(job && job.host)) RAN.push({ name, from, to: now });   // answered by the host: it never held the script thread
  while (RECENT.length && (RECENT[0].at < now - RECENT_MS || RECENT.length > 4000)) RECENT.shift();
  while (RAN.length && (RAN[0].to < now - RECENT_MS || RAN.length > 4000)) RAN.shift();
  if (ms > t.max) t.max = ms;
  if (ms > 5000) t.slow++;
}
function fnTimes() {
  const o = {};
  for (const [k, t] of FN_TIMES) o[k] = { n: t.n, avgMs: Math.round(t.ms / t.n), maxMs: t.max, waitMs: Math.round(t.wait / t.n), netMs: Math.round(t.net / t.n), slow: t.slow, err: t.err };
  return o;
}
/** the same per function over the last RECENT_MS (netMs = the part spent waiting on BGF inside the call) */
function recentTimes() {
  const now = Date.now(), o = {};
  for (const r of RECENT) {
    if (r.at < now - RECENT_MS) continue;
    const t = o[r.name] || (o[r.name] = { n: 0, ms: 0, max: 0, wait: 0, net: 0, reqs: 0 });
    t.n++; t.ms += r.ms; t.wait += r.wait; t.net += r.net; t.reqs += r.n; if (r.ms > t.max) t.max = r.ms;
  }
  for (const k of Object.keys(o)) { const t = o[k]; o[k] = { n: t.n, avgMs: Math.round(t.ms / t.n), maxMs: t.max, waitMs: Math.round(t.wait / t.n), netMs: Math.round(t.net / t.n), reqs: t.reqs }; }
  return o;
}
/** the last calls that waited over BLOCKED_MS in the queue, and which calls held the thread meanwhile (newest last, at most 30) */
function blockedCalls() {
  const now = Date.now();
  return RECENT.filter(r => r.blockedBy && r.at >= now - RECENT_MS).slice(-30).map(r => ({ agoS: Math.round((now - r.at) / 1000), fn: r.name, ms: r.ms, waitMs: r.wait, blockedBy: r.blockedBy }));
}
function fnOf(body) { try { return JSON.parse(body).fn; } catch (e) { return ''; } }

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
function send(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, Object.assign({ 'Content-Type': type, 'Cache-Control': 'no-store' }, CORS, extra));
  res.end(body);
}
/** true when a warm-up was queued */
function warmUp(script, turn) {
  if (!script.ready || script.closing || script.busy || script.nested || script.queue.length) return false;
  const t0 = Date.now(), job = { type: 'warm', fn: 'warm', turn, bg: true };
  script.call(job).then((m) => {
    timeFn('warm', t0, job, !m.err, m);
    if (m.err) log('warm failed:', m.err);
  });
  return true;
}
/** the request body as bytes. drain: read an over-long one to its end (up to 3 x max) so the refusal reaches the phone */
function readRaw(req, max, drain) {
  return new Promise((resolve, reject) => {
    // req lives on after the body is read: once settled, its listeners must keep neither the body nor the promise that
    // carries it, so they reach resolve / reject only through ok / no, which done() drops
    let chunks = [], n = 0, ok = resolve, no = reject;
    const done = (err, body) => { const f = err ? no : ok; ok = no = null; chunks = []; if (f) f(err || body); };
    const tooBig = () => Object.assign(new Error('too large'), { code: 413 });
    req.on('data', c => {
      n += c.length;
      if (n <= max) { chunks.push(c); return; }
      chunks = [];
      if (!drain || n > max * 3) { done(tooBig()); req.destroy(); }
    });
    req.on('end', () => done(n > max ? tooBig() : null, n > max ? null : Buffer.concat(chunks)));
    req.on('error', e => done(e));
    req.on('close', () => { if (!req.complete) done(new Error('closed')); });
  });
}
const readBody = (req, max) => readRaw(req, max).then(b => b.toString('utf8'));

export async function main() {
  const cfg = readJson(CFG.config, {});
  if (E.CHWISIK_API_TEST_CFG) Object.assign(cfg, JSON.parse(E.CHWISIK_API_TEST_CFG));
  let mode = 'proxy';
  try { mode = fs.readFileSync(path.join(CFG.data, 'mode'), 'utf8').trim() === 'local' ? 'local' : 'proxy'; } catch (e) { /* proxy */ }
  const t0 = Date.now();
  const mailer = new Mailer(cfg);
  let script = null, sched = null, uploading = 0, warmTimer = null;
  cfg.photoKey = '';   // made here only, whatever config.json says
  if (mode === 'local') {
    try { cfg.photoKey = photoKey(photoDir()); } catch (e) { log('사진첩 off, no key:', errText(e)); }
    script = new Script(cfg);
    script.onMail = (m) => mailer.send(m);
    sched = new Scheduler(script, path.join(CFG.data, 'sched.json'), (fn, err) => mailer.send({
      to: cfg.ownerEmail, subject: '[직원 취식 목록] 자동 실행 실패: ' + fn,
      body: fn + ' 자동 실행이 실패했어요 (' + formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') + ').\n\n' + err +
        '\n\n취식 앱 더보기 > 관리 에서 다시 가져오기를 할 수 있어요.'
    }));
    if (!cfg.noTriggers) {   // noTriggers: a rehearsal on the PC (tools/vm_move.py rehearse) must not log in to BGF
      setInterval(() => sched.tick(), 20000).unref();
      setTimeout(() => sched.tick(), 3000).unref();
    }
    const warmMs = cfg.warmMs === undefined ? WARM_MS : Number(cfg.warmMs);
    let turn = 0;
    if (warmMs > 0) (warmTimer = setInterval(() => { if (warmUp(script, turn)) turn++; }, warmMs)).unref();
  }
  const stats = { calls: 0, errors: 0, proxied: 0, slow: 0 };
  const isReady = () => mode !== 'local' || !!(script && script.ready && !script.closing);
  const buckets = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.at > 60000) buckets.delete(k); }, 60000).unref();
  const allow = (ip) => {
    const now = Date.now(); let b = buckets.get(ip);
    if (!b) { b = { n: CFG.rateBurst, at: now }; buckets.set(ip, b); }
    b.n = Math.min(CFG.rateBurst, b.n + (now - b.at) / 1000 * CFG.ratePerSec); b.at = now;
    if (b.n < 1) return false;
    b.n -= 1; return true;
  };

  const server = http.createServer(async (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (e) { send(res, 400, '{"ok":false,"err":"bad request"}'); return; }
    const p = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'OPTIONS') { send(res, 204, ''); return; }
      if (p === '/api/ping') { send(res, 200, JSON.stringify({ ok: true, mode, now: Date.now() })); return; }
      if (p === '/api/health') {   // like ping outside the rate bucket; 503 while the script thread can't take calls
        const ready = isReady();
        send(res, ready ? 200 : 503, JSON.stringify({ ok: ready, mode, ready, uptime: Math.round((Date.now() - t0) / 1000) }));
        return;
      }
      const pic = (req.method === 'GET' || req.method === 'HEAD') && /^\/photo\/([A-Za-z0-9-]{1,40})\/([0-9a-f]{32})\/(t|m|f)$/.exec(p);
      // a good link doesn't count against the rate bucket: one gallery page asks for hundreds of thumbnails
      const signed = !!pic && photoLinkOk(cfg.photoKey, pic[1], pic[2], url.searchParams);
      if (!signed && !allow(ip)) { send(res, 429, JSON.stringify({ ok: false, err: '요청이 너무 많아요. 잠시 후 다시 해 주세요.' })); return; }
      if (pic) {
        if (!signed) { send(res, 403, JSON.stringify({ ok: false, err: '사진 주소가 지났어요. 사진첩을 다시 열어 주세요.' })); return; }
        await photoFile(req, res, pic[1], pic[2], pic[3], url.searchParams);
        return;
      }
      if (p === '/api/photo' && req.method === 'POST') {
        stats.calls++;
        if (mode !== 'local' || !cfg.photoKey) { req.resume(); send(res, 200, JSON.stringify({ ok: false, err: '지금은 사진을 올릴 수 없어요.' })); return; }
        const len = Number(req.headers['content-length']) || 0;
        if (len > PHOTO.body) {   // said by its length: refused without an upload slot or a buffer
          const refuse = (extra) => send(res, 413, JSON.stringify({ ok: false, err: PHOTO_BIG }), undefined, extra);
          if (len > PHOTO.body * 3) refuse({ Connection: 'close' });
          else {   // read to its end and dropped first: an answer in mid-upload can reach the phone as a connection error
            const slow = setTimeout(() => req.destroy(), PHOTO.readMs);
            req.on('end', () => refuse());
            req.on('close', () => clearTimeout(slow));
            req.on('error', () => { /* the phone went away */ });
          }
          req.resume();
          return;
        }
        if (uploading >= PHOTO.atOnce) { req.resume(); send(res, 503, JSON.stringify({ ok: false, err: '사진을 올리는 사람이 많아요. 잠시 후 다시 해 주세요.' })); return; }
        uploading++;
        const slow = setTimeout(() => req.destroy(), PHOTO.readMs);
        try {
          let buf;
          try { buf = await readRaw(req, PHOTO.body, true); } catch (e) {
            if (e.code !== 413) throw e;
            send(res, 413, JSON.stringify({ ok: false, err: PHOTO_BIG }));
            return;
          } finally { clearTimeout(slow); }
          const answer = photoUpload(buf, script, cfg.photoKey);
          buf = null;
          const out = await answer;
          if (!out.ok) stats.errors++;
          send(res, 200, JSON.stringify(out));
        } finally { uploading--; }
        return;
      }
      if (p === '/api/backup' && req.method === 'GET') {   // vm/backup.mjs on the VM itself only (Caddy always adds X-Forwarded-For)
        const local = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '') && !req.headers['x-forwarded-for'];
        if (!local || mode !== 'local') { send(res, 404, JSON.stringify({ ok: false, err: 'not found' })); return; }
        const m = await script.call({ type: 'backup' });
        send(res, 200, JSON.stringify(m.err ? { ok: false, err: m.err } : { ok: true, r: m.r }));
        return;
      }
      if (p === '/api/stats' && req.method === 'GET') {
        const mu = process.memoryUsage(), mb = (n) => Math.round(n / 1048576);
        send(res, 200, JSON.stringify({ ok: true, mode, ready: isReady(), mem: { rssMb: mb(mu.rss), heapMb: mb(mu.heapUsed) }, uptime: Math.round((Date.now() - t0) / 1000), queue: script ? script.queue.length : 0, ...stats, mails: { way: mailer.way, sent: mailer.sent, failed: mailer.failed }, fns: fnTimes(), recent: recentTimes(), blocked: blockedCalls() }));
        return;
      }
      if ((p === '/api' || p === '/exec') && req.method === 'POST') {
        const body = await readBody(req, CFG.bodyMax);
        stats.calls++;
        if (mode !== 'local') {
          stats.proxied++;
          const r = await request(cfg.upstream, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: Buffer.from(body, 'utf8'), timeoutMs: 330000 });
          if (r.error || r.code !== 200) { stats.errors++; send(res, 200, JSON.stringify({ ok: false, err: '서버에 닿지 못했어요. 잠시 후 다시 해 주세요.' })); return; }
          send(res, 200, r.body);
          return;
        }
        const ts = Date.now();
        const page = getPageFast(body);
        if (page !== null) {
          timeFn('getPage', ts, { host: true, started: ts }, true);
          send(res, 200, page);
          return;
        }
        const fn = fnOf(body), job = { type: 'post', fn, body, bg: BG_FNS.has(fn), nest: NEST_FNS.has(fn) }, m = await script.call(job);
        timeFn(fn, ts, job, !m.err && typeof m.text === 'string' && m.text.startsWith('{"ok":true'), m);
        if (Date.now() - ts > 5000) stats.slow++;
        if (m.err) { stats.errors++; send(res, 200, JSON.stringify({ ok: false, err: m.err })); return; }
        send(res, 200, m.text);
        return;
      }
      if (p === '/gsr' && req.method === 'POST') {
        if (mode !== 'local') { send(res, 200, JSON.stringify({ ok: false, err: '잠시 후 다시 해 주세요.' })); return; }
        let j = {};
        try { j = JSON.parse(await readBody(req, CFG.bodyMax)); } catch (e) { send(res, 400, '{"ok":false,"err":"bad request"}'); return; }
        const m = await script.call({ type: 'gsr', fn: String(j.fn || ''), args: Array.isArray(j.args) ? j.args : [] });
        send(res, 200, JSON.stringify(m.err ? { ok: false, err: m.err } : { ok: true, r: m.r }));
        return;
      }
      if (p === '/exec' && req.method === 'GET') {
        if (mode !== 'local') { send(res, 302, '', 'text/plain', { Location: cfg.upstream + url.search }); return; }
        const params = {};
        url.searchParams.forEach((v, k) => { if (!(k in params)) params[k] = v; });
        const m = await script.call({ type: 'get', params, query: url.search.slice(1) });
        if (m.err) { send(res, 500, '<!DOCTYPE html><meta charset="utf-8"><p>오류: ' + m.err.replace(/</g, '&lt;') + '</p>', 'text/html; charset=utf-8'); return; }
        if (m.html !== undefined) { send(res, 200, pageHtml(m), 'text/html; charset=utf-8', { 'X-Frame-Options': 'SAMEORIGIN' }); return; }
        send(res, 200, m.text, (m.mime || 'text/plain') + '; charset=utf-8');
        return;
      }
      if (p === '/' && req.method === 'GET') { send(res, 302, '', 'text/plain', { Location: STAFF_URL }); return; }
      send(res, 404, JSON.stringify({ ok: false, err: 'not found' }));
    } catch (e) {
      stats.errors++;
      log('request failed', req.method, p, errText(e));
      if (!res.headersSent) send(res, e && e.code === 413 ? 413 : 500, JSON.stringify({ ok: false, err: '서버 오류예요. 다시 해 주세요.' }));
    }
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  server.requestTimeout = 400000;
  await new Promise(r => server.listen(CFG.port, CFG.host, r));
  log('chwisik-api listening on', CFG.host + ':' + CFG.port, 'mode', mode, 'data', CFG.data);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    log('stopping');
    clearInterval(warmTimer);
    server.close();
    if (script) await script.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return { server, script, mailer, sched, mode };
}

export { Script, Scheduler, Mailer, request, pageHtml, getPageFast };

// command line: one execution as the owner, the service stopped (it holds the data files)
async function runOnce(expr) {
  const cfg = readJson(CFG.config, {});
  const { createGasEnv } = await import('./gas-env.mjs');
  const fetched = await import('node:child_process');
  const env = createGasEnv({
    dataDir: CFG.data, appDir: CFG.appDir, serverFiles: serverFiles(CFG.serverDir),
    cfg: { ownerEmail: cfg.ownerEmail || '', execUrl: cfg.execUrl || '', apiUrl: cfg.apiUrl || '' },   // no photoKey: 사진첩 calls are the service's
    hooks: {
      fetch: (req) => {   // synchronous, through curl (the command line only)
        const args = ['-sS', '-m', '30', '-X', req.method, '-D', '-', '-o', '-'];
        for (const [k, v] of Object.entries(req.headers || {})) args.push('-H', k + ': ' + v);
        if (req.body) args.push('--data-binary', '@-');
        if (req.follow) args.push('-L');
        args.push(req.url);
        const out = fetched.spawnSync('curl', args, { input: req.body ? Buffer.from(req.body, 'base64') : undefined, maxBuffer: 64 << 20 });
        if (out.status !== 0) return { error: String(out.stderr || 'curl failed').slice(0, 200) };
        const buf = out.stdout; let i = 0, code = 0, headers = {};
        for (;;) {   // the last header block wins (redirects, 100 Continue)
          const end = buf.indexOf('\r\n\r\n', i);
          if (end < 0 || !/^HTTP\//.test(buf.toString('latin1', i, i + 5))) break;
          const lines = buf.toString('latin1', i, end).split('\r\n');
          code = Number(lines[0].split(' ')[1]); headers = {};
          for (const l of lines.slice(1)) { const c = l.indexOf(':'); if (c > 0) { const k = l.slice(0, c).toLowerCase(), v = l.slice(c + 1).trim(); if (k === 'set-cookie') (headers[k] = headers[k] || []).push(v); else headers[k] = v; } }
          i = end + 4;
        }
        return { code, headers, body: buf.subarray(i).toString('base64') };
      },
      mail: (m) => console.error('(mail not sent from the command line)', m.subject)
    }
  });
  try {
    const r = env.run(expr, { admin: true });
    console.log(JSON.stringify(r === undefined ? null : r, null, 1));
  } finally { env.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.argv[2] === 'run') runOnce(process.argv[3] || 'null').catch(e => { console.error(errText(e)); process.exit(1); });
  else main().catch(e => { console.error(e); process.exit(1); });
}
