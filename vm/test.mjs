// Offline checks of the VM server (docs/DEVNOTES.md → The VM): `node vm/test.mjs`. Nothing here talks to Google, BGF or
// the VM: BGF is a fake on 127.0.0.1 (the fake of tests/mock.js over HTTP), Apps Script (proxy mode) is a fake too.
// A: the stand-ins' formats; B: a dump loaded and checked cell by cell; C: the stores survive a reopen; D: the real
// server (chwisik-api.mjs as a child process) in local mode, end to end with BGF imports; E: the trigger scheduler;
// F: proxy mode. The passwords here are made up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatDate, formatCell, createGasEnv } from './gas-env.mjs';
import { load, check, columnFormats, toStored } from './load.mjs';
import { Scheduler, Mailer, Script, CFG, getPageFast } from './chwisik-api.mjs';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const APP = path.join(ROOT, 'apps-script');
const SERVER_FILES = ['Code.gs', 'Oct2026.gs'].map(f => path.join(APP, f));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'chwisik-vm-'));
let n = 0, bad = 0;
function ok(name, cond, extra) { n++; if (cond) console.log('ok  ', name); else { bad++; console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const KST = (d, f) => formatDate(d, 'Asia/Seoul', f);
const now = new Date(), day = k => KST(new Date(now.getTime() - k * 86400000), 'yyyy-MM-dd'), ymd = k => day(k).replace(/-/g, '');
const mon = day(1).slice(0, 7), thisMon = day(0).slice(0, 7);

// ---------------- A. formats ----------------
const t0 = new Date(Date.UTC(2026, 11, 3, 15, 4, 5));   // 2026-12-04 00:04:05 KST
ok('A formatDate KST', KST(t0, 'yyyy-MM-dd HH:mm:ss') === '2026-12-04 00:04:05' && KST(t0, "M/d 'at' H:mm") === '12/4 at 0:04');
ok('A formatDate UTC', formatDate(t0, 'UTC', 'yyyyMMdd HH') === '20261203 15');
ok('A formatCell numbers', formatCell(1234.5, '#,##0') === '1,235' && formatCell(1234, '') === '1234' && formatCell(0.1 + 0.2, '') === '0.3' && formatCell(2, '0.00') === '2.00' && formatCell(true, '') === 'TRUE');
ok('A formatCell text and blanks', formatCell('0123', '@') === '0123' && formatCell('', '#,##0') === '' && formatCell({ v: 5, x: '5개' }, '') === '5개');
ok('A columnFormats: the common one under the header', JSON.stringify(columnFormats([['@', '@'], ['#,##0', 'General'], ['#,##0', 'General']], [['a', 'b'], [1, 2], [3, 4]])) === '{"1":"#,##0"}');
ok('A toStored keeps a differing display only', toStored(1200, '1,200', '', '#,##0') === 1200 && JSON.stringify(toStored(1200, '₩1,200', '', '#,##0')) === '{"v":1200,"x":"₩1,200"}' &&
  JSON.stringify(toStored({ $d: 5 }, '1970-01-01', '', '')) === '{"d":5,"x":"1970-01-01"}' && JSON.stringify(toStored(3, '3', '=1+2', '')) === '{"f":"=1+2","v":3,"x":"3"}');

// ---------------- B. a dump as Apps Script's vmDump gives it ----------------
const memEnv = createGasEnv({ dataDir: null, appDir: APP, serverFiles: SERVER_FILES });
const HEAD = memEnv.ctx.HEADERS.slice(), SHEAD = memEnv.ctx.SHIFT_HEADERS.slice();
memEnv.close();
const d1 = new Date(day(1) + 'T00:00:00+09:00'), d1t = new Date(day(1) + 'T10:00:00+09:00');
const line = ['900-1', { $d: d1.getTime() }, { $d: d1t.getTime() }, '삼각김밥', 'c1', '간편식', 1, 800, 800, 1200, 1200, '900', '', '', '', '', mon, '', ''];
const lineShown = ['900-1', day(1), day(1) + ' 10:00:00', '삼각김밥', 'c1', '간편식', '1', '800', '800', '1,200', '1,200', '900', '', '', '', '', mon, '', ''];
const fmtRow = HEAD.map((h, i) => (i >= 7 && i <= 10 ? '#,##0' : i === 11 || i === 16 ? '@' : i === 1 ? 'yyyy-mm-dd' : i === 2 ? 'yyyy-mm-dd hh:mm:ss' : 'General'));
const sheet = (name, values, display, formats, formulas) => ({ name, maxRows: 1000, maxCols: 26, frozen: 1, values, display: display || values.map(r => r.map(String)), formats: formats || values.map(r => r.map(() => 'General')), formulas: formulas || values.map(() => null) });
const dump = {
  at: Date.now(), host: 'apps-script', title: '직원 취식 목록',
  props: { ACCESS_OFF: '1', BGF_PW: 'pw-a', BGF_PW_31949: 'pw-b', VER: '100', LIVE_TRIGGER: '5', OCT_IMPORT: '1', OCT_APPLY: '1', OCT_APPLY2: '1', JEO_BACKFILL: '1', JEO_DIV: '31', BAK_H: 'google-file-id', FROZEN: '1' },
  sheets: [
    sheet('폐기목록', [HEAD, line], [HEAD, lineShown], [HEAD.map(() => '@'), fmtRow]),
    sheet('직원', [['이름(전체)', '폐기용 이름', '메모', '비밀번호(암호)'], ['김성휘', '성휘', '', ''], ['전병훈', '병훈', '', '']]),
    sheet('출근일지', [SHEAD]),
    sheet('월별 합계', [['울산둘리점 월별 합계 (폐기목록 시트에서 자동 계산)', ''], ['', ''], ['=QUERY(…)', ''], ['2026-11', '취식']],
      [['울산둘리점 월별 합계 (폐기목록 시트에서 자동 계산)', ''], ['', ''], ['월', '구분'], ['2026-11', '취식']], null, [null, null, ['=QUERY(…)', ''], null]),
    sheet('가져오기 기록', [['실행시각', '대상 기간', '전표 수', '새 품목', '결과']])
  ]
};
const DATA = path.join(TMP, 'data');
const res = load(dump, DATA);
ok('B load', res.ok !== false && res.sheets.length === 5 && fs.readFileSync(path.join(DATA, 'mode'), 'utf8').trim() === 'local', res);
const diff = check(dump, DATA);
ok('B every cell, display and property as in the dump', diff.length === 0, diff);
let threw = ''; try { load(dump, DATA); } catch (e) { threw = e.message; }
ok('B a second load needs --force', /--force/.test(threw), threw);
{
  const env = createGasEnv({ dataDir: DATA, appDir: APP, serverFiles: SERVER_FILES, cfg: { ownerEmail: 'o@x' } });
  const r = env.run(ctx => {
    const sh = ctx.SpreadsheetApp.getActive().getSheetByName('폐기목록');
    return { disp: sh.getRange(2, 1, 1, 19).getDisplayValues()[0], val: sh.getRange(2, 2).getValue() instanceof Date, last: sh.getLastRow(), props: ctx.PropertiesService.getScriptProperties().getProperties(), sum: ctx.SpreadsheetApp.getActive().getSheetByName('월별 합계').getLastRow() };
  });
  ok('B display values as Google showed them', JSON.stringify(r.disp) === JSON.stringify(lineShown), r.disp);
  ok('B a date stays a date', r.val && r.last === 2);
  ok('B FROZEN / BAK_* left behind, LIVE_TRIGGER (minutes) kept', r.props.FROZEN === undefined && r.props.BAK_H === undefined && r.props.BGF_PW === 'pw-a' && r.props.LIVE_TRIGGER === '5', r.props.LIVE_TRIGGER);
  ok('B 월별 합계: only the title and the formula', r.sum === 3);
  ok('B triggers made like setup()', env.triggers().map(t => t.fn + ':' + t.kind).sort().join() === 'liveTick:minutes,nightly:daily');
  // ---------------- C. writes persist ----------------
  env.run(ctx => { ctx.SpreadsheetApp.getActive().getSheetByName('직원').appendRow(['박경현', '경현', '메모', '']); ctx.PropertiesService.getScriptProperties().setProperty('X_TEST', 'y'); });
  env.close();
  const env2 = createGasEnv({ dataDir: DATA, appDir: APP, serverFiles: SERVER_FILES });
  const r2 = env2.run(ctx => [ctx.SpreadsheetApp.getActive().getSheetByName('직원').getRange(4, 1, 1, 3).getValues()[0].join(), ctx.PropertiesService.getScriptProperties().getProperty('X_TEST')]);
  ok('C a row and a property survive a reopen', r2[0] === '박경현,경현,메모' && r2[1] === 'y', r2);
  env2.run(ctx => { ctx.SpreadsheetApp.getActive().getSheetByName('직원').deleteRow(4); ctx.PropertiesService.getScriptProperties().deleteProperty('X_TEST'); });
  const found = env2.run(ctx => { const m = ctx.SpreadsheetApp.getActive().getSheetByName('직원'), f = () => m.getRange(1, 1, 3, 2).createTextFinder('병훈'); return [f().findAll().map(x => x.getRow() + ':' + x.getColumn()).join(), f().findNext().getColumn(), m.getRange(1, 1, 3, 2).createTextFinder('없음').findAll().length]; });
  ok('C createTextFinder: findAll gives every match, findNext the first', found[0] === '3:1,3:2' && found[1] === 1 && found[2] === 0, found);
  const waiting = [], told = [];
  for (const id of [1, 2]) waiting.push({ job: { id }, resolve: x => told.push(x) });
  Script.prototype.drain.call({ queue: waiting });
  ok('C at a stop every waiting call is told', waiting.length === 0 && told.map(x => x.id).join() === '1,2' && told.every(x => /재시작/.test(x.err)), told);
  // ---------------- C2. a nested run: a read beside a call that waits on BGF (gas-env.mjs refuse) ----------------
  const nestTry = (fn) => { let e = ''; try { env2.run(fn, { nested: true }); } catch (x) { e = x.message; } return [e, env2.refused()]; };
  const rd = env2.run(ctx => ctx.PropertiesService.getScriptProperties().getProperty('BGF_PW'), { nested: true });
  ok('C2 nested: a read runs and is not refused', rd === 'pw-a' && !env2.refused(), [rd, env2.refused()]);
  const state = () => env2.run(ctx => {
    const d = ctx.SpreadsheetApp.getActive(), m = d.getSheetByName('직원');
    return JSON.stringify([d.getSheets().map(x => x.getName()), m.getLastRow(), m.getMaxColumns(), d.getSheetByName('폐기목록').getRange(1, 1).getValue(),
      ctx.ScriptApp.getProjectTriggers().length, ctx.PropertiesService.getScriptProperties().getProperty('X_NEST')]);
  });
  const s0 = state();
  const tried = [
    ctx => ctx.UrlFetchApp.fetch('https://store.bgfretail.com/x'),
    ctx => ctx.MailApp.sendEmail('a@x', 's', 'b'),
    ctx => ctx.PropertiesService.getScriptProperties().setProperty('X_NEST', '1'),
    ctx => ctx.LockService.getScriptLock().waitLock(1000),
    ctx => ctx.SpreadsheetApp.getActive().getSheetByName('직원').appendRow(['둘', '둘', '', '']),
    ctx => ctx.SpreadsheetApp.getActive().getSheetByName('직원').insertColumnsAfter(4, 2),
    ctx => ctx.SpreadsheetApp.getActive().getSheetByName('폐기목록').getRange(1, 1).setValue('x'),
    ctx => ctx.SpreadsheetApp.getActive().getSheetByName('폐기목록').getRange('A:A').setNumberFormat('0'),
    ctx => ctx.SpreadsheetApp.getActive().insertSheet('X_NEST'),
    ctx => ctx.ScriptApp.newTrigger('nightly').timeBased().everyDays(1).atHour(3).create()
  ].map(nestTry);
  let tl; env2.run(ctx => { tl = ctx.LockService.getScriptLock().tryLock(1000); }, { nested: true });
  const tlRef = env2.refused(), s1 = state();
  ok('C2 nested: fetch, mail, a property, the script lock and a sheet / cell / column / format / trigger change are refused before anything changes',
    tried.every(([e, r]) => /beside another call/.test(e) && r) && tl === false && tlRef && s0 === s1, [tried, tl, tlRef, s0, s1]);
  const cc = env2.run(ctx => { const c = ctx.CacheService.getScriptCache(); c.put('n_ok', '1', 60); return c.get('n_ok'); }, { nested: true });
  nestTry(ctx => { ctx.CacheService.getScriptCache().put('n_bad', '1', 60); ctx.SpreadsheetApp.getActive().insertSheet('X_NEST'); });
  nestTry(ctx => { try { ctx.SpreadsheetApp.getActive().insertSheet('X_NEST'); } catch (e) { /* caught, like otherShifts_ */ } ctx.CacheService.getScriptCache().put('n_bad2', '1', 60); });
  ok('C2 nested: its cache writes are seen inside it and kept, unless it was refused (also when the refusal was caught)',
    cc === '1' && env2.cache.get('n_ok') === '1' && env2.cache.get('n_bad') === null && env2.cache.get('n_bad2') === null, [cc, env2.cache.get('n_ok'), env2.cache.get('n_bad'), env2.cache.get('n_bad2')]);
  // the review's path: 둘리's getMonth reaches 두왕's sheet setup (otherShifts_ -> inStore_ -> storeSheets_) when 두왕's SHEETS mark
  // is gone; Code.gs catches the refusal there, so the month built without 두왕 must not stay in the cache (D below runs on this)
  const postIn = (ctx, body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body), type: 'text/plain', length: 1 }, parameter: {}, parameters: {}, contentLength: 1 }).getContent());
  const made = env2.run(ctx => { const x = postIn(ctx, { fn: 'getBoot', args: ['', ''], store: '31949' }); ctx.PropertiesService.getScriptProperties().deleteProperty('SHEETS_31949'); return x.ok; });
  env2.run(ctx => postIn(ctx, { fn: 'getMonth', args: [thisMon, ''], store: '25377' }), { nested: true });
  const monRef = env2.refused();
  const vNow = env2.run(ctx => { ctx.useStore_('25377'); return ctx.version_(); });
  const kept = env2.run(ctx => ctx.bigGet_('mo|25377|' + thisMon + '|' + vNow));
  ok("C2 nested: 둘리's getMonth that reaches 두왕's sheet setup is refused, its month not kept, 두왕's mark not written",
    made && monRef && kept === null && env2.run(ctx => ctx.PropertiesService.getScriptProperties().getProperty('SHEETS_31949')) == null, [made, monRef, kept && Object.keys(kept)]);
  env2.close();
}

// ---------------- the fake BGF (tests/mock.js, over HTTP) ----------------
const RS = '\x1e', US = '\x1f';
function ssv(vars, dss) {
  const p = ['SSV:utf-8'];
  Object.keys(vars).forEach(k => p.push(k + '=' + vars[k]));
  Object.keys(dss).forEach(name => { const rows = dss[name]; const cols = rows.cols || Object.keys(rows[0] || {}); p.push('Dataset:' + name); p.push(['_RowType_'].concat(cols.map(c => c + ':STRING(256)')).join(US)); rows.forEach(r => p.push(['N'].concat(cols.map(c => r[c] === undefined ? '\x03' : r[c])).join(US))); p.push(''); });
  return p.join(RS) + RS;
}
function parseReq(buf) {
  const recs = buf.toString('utf8').split(RS), vars = {}, ds = {}; let cur = null, cols = null;
  for (let i = 1; i < recs.length; i++) {
    const rec = recs[i];
    if (rec.startsWith('Dataset:')) { cur = rec.slice(8); ds[cur] = []; continue; }
    if (cur === null) { const eq = rec.indexOf('='); if (eq > 0) vars[rec.slice(0, eq)] = rec.slice(eq + 1); continue; }
    if (rec === '') { cur = null; continue; }
    if (rec.startsWith('_RowType_')) { cols = rec.split(US).slice(1).map(c => c.split(':')[0]); continue; }
    const f = rec.split(US), o = {}; cols.forEach((c, k) => { o[c] = f[k + 1]; }); ds[cur].push(o);
  }
  return { vars, ds };
}
function slip(no, id, k, lines) { return { head: { CHIT_NO: no, CHIT_ID: id, CHIT_FLAG: '', CHIT_YMD: ymd(k), ITEM_CNT: String(lines.length), CRE_YMDHMS: ymd(k) + '093000' }, lines: lines.map((nm, i) => ({ CHIT_NO: no, CHIT_SEQ: String(i + 1), ITEM_CD: 'i' + i, ITEM_NM: nm, LARGE_NM: '간편식', QTY: '1', WONGA_PRICE: '700.4', WONGA_AMT: '700.4', MAEGA_PRICE: '1100', MAEGA_AMT: '1100' })) }; }
const BGF = {
  pw: { '25377': 'pw-a', '31949': 'pw-b' }, logins: 0, calls: [], delay: 0,   // delay: ms every answer is held (a slow BGF)
  jumpo: { '25377': { STORE_CD: '25377', STORE_NM: '울산둘리점', USER_NO: '25377' }, '31949': { STORE_CD: '31949', PRE_STORE_CD: '170001', STORE_NM: '울산두왕점', USER_NO: '31949', SGGD_CD: '31140999', LOGIN_USER_NO: '31949' } },
  slips: { '25377': [slip('A100', '04', 0, ['둘리 김밥', '둘리 우유'])], '31949': [slip('B200', '04', 0, ['두왕 김밥'])] }
};
const bgf = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const u = req.url, cookie = req.headers.cookie || '';
    let body = '', headers = { 'Content-Type': 'text/plain; charset=UTF-8' };
    BGF.calls.push(u);
    if (req.method === 'GET') body = 'ok';
    else {
      const q = parseReq(Buffer.concat(chunks));
      if (u === '/login/login') {
        const l = q.ds.ds_login[0]; BGF.logins++;
        if (BGF.pw[l.USER_NO] && BGF.pw[l.USER_NO] === l.PASSWD) { body = ssv({ 'ErrorCode:string': '0' }, { GDS_JUMPO: [BGF.jumpo[l.USER_NO]], GDS_MSG: [] }); headers['Set-Cookie'] = ['JSESSIONID=sess' + l.USER_NO + '; Path=/', 'WMONID=x; Path=/']; }
        else body = ssv({ 'ErrorCode:string': '0' }, { GDS_MSG: [{ MSG_CONT: '비밀번호 오류' }] });
      } else {
        const m = cookie.match(/JSESSIONID=sess(\d+)/), who = m && m[1];
        if (!who) body = ssv({ 'ErrorCode:string': '-1', 'ErrorMsg:string': '세션 없음' }, {});
        else if (u === '/stco010/selComCd') body = ssv({ 'ErrorCode:string': '0' }, { _ds_S312: [{ CODE: '10', NAME: '폐기' }, { CODE: '31', NAME: '저회전상품철수' }] });
        else if (u === '/stgj020/search') {
          const s = q.ds.dsSearch[0];
          body = s.strStoreCd !== who ? ssv({ 'ErrorCode:string': '-2', 'ErrorMsg:string': '점포 다름' }, {})
            : ssv({ 'ErrorCode:string': '0' }, { dsList: Object.assign((BGF.slips[who] || []).filter(c => s.strChitDiv === '' || (s.strChitDiv === '10' ? c.head.CHIT_ID === '04' : c.head.CHIT_ID === '24')).map(c => c.head), { cols: ['CHIT_NO', 'CHIT_ID', 'CHIT_FLAG', 'CHIT_YMD', 'ITEM_CNT', 'CRE_YMDHMS'] }) });
        } else if (u === '/stjs070/getJnlData') {   // 영수증 조회 (인수인계): one receipt of today for 둘리 (the kept list hoRefresh_ makes)
          const day = ymd(0).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3');
          const lines = ['CU 테스트점', '', '', who + '   ' + day + '(금)  POS-01    ', '----------------------------------', '  POS 인수 인계', '신규 근무자 : 01',
            ' 1000 원 권           13    13,000', '----------------------------------', '현 금  합 계' + '13,000'.padStart(22), '현 금  재 고' + '13,000'.padStart(22),
            '과   부   족' + '0'.padStart(22), '----------------------------------', '인계자 서명', '', '', '객층:00 담당:이*원   NO:8426 07:06', ''];
          body = ssv({ 'ErrorCode:string': '0' }, { dsList: Object.assign(who === '25377' ? lines.map(l => ({ JNL_NO: '1', JNL_CODE: '[NOR]', JNL_CONT: l })) : [], { cols: ['JNL_NO', 'JNL_CODE', 'JNL_CONT'] }) });
        } else if (/searchDetail/.test(u)) {
          const s = q.ds.dsSearch[0], rows = [];
          (BGF.slips[who] || []).forEach(c => { if (s.strChitNoList.indexOf("'" + c.head.CHIT_NO + "'") >= 0) c.lines.forEach(l => rows.push(l)); });
          body = ssv({ 'ErrorCode:string': '0' }, { dsListType1: Object.assign(rows, { cols: ['CHIT_NO', 'CHIT_SEQ', 'ITEM_CD', 'ITEM_NM', 'LARGE_NM', 'QTY', 'WONGA_PRICE', 'WONGA_AMT', 'MAEGA_PRICE', 'MAEGA_AMT'] }) });
        } else body = ssv({ 'ErrorCode:string': '-9', 'ErrorMsg:string': 'unknown ' + u }, {});
      }
    }
    setTimeout(() => { res.writeHead(200, headers); res.end(body); }, BGF.delay);
  });
});
await new Promise(r => bgf.listen(0, '127.0.0.1', r));
const BGF_URL = 'http://127.0.0.1:' + bgf.address().port;

// ---------------- the server as a child process ----------------
async function freePort() { const s = http.createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function startServer(dataDir, cfg, fixedPort) {
  const port = fixedPort || await freePort();
  const child = spawn(process.execPath, [path.join(HERE, 'chwisik-api.mjs')], {
    env: Object.assign({}, process.env, { CHWISIK_API_PORT: String(port), CHWISIK_API_DATA: dataDir, CHWISIK_API_CONFIG: path.join(TMP, 'none.json'),
      CHWISIK_API_SERVER: APP, CHWISIK_API_APP: APP, CHWISIK_API_TEST_CFG: JSON.stringify(cfg), TZ: 'Asia/Seoul' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) { try { const r = await fetch(base + '/api/ping'); if (r.ok) break; } catch (e) { /* not yet */ } await sleep(100); }
  return { child, base, log: () => out, stop: async () => { child.kill('SIGTERM'); await new Promise(r => { if (child.exitCode !== null) r(); else child.on('exit', r); }); } };
}
const post = async (base, body, p = '/api') => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: typeof body === 'string' ? body : JSON.stringify(body) }); return r.json(); };
const cfg = { ownerEmail: 'o@x', apiUrl: 'https://vm.test/api', execUrl: 'https://vm.test/exec', warmMs: 0, rewrite: { 'https://store.bgfretail.com': BGF_URL } };

// ---------------- D. local mode, end to end ----------------
let srv = await startServer(DATA, cfg);
try {
  const ping = await (await fetch(srv.base + '/api/ping')).json();
  ok('D ping: local mode', ping.ok && ping.mode === 'local', ping);
  const opt = await fetch(srv.base + '/api', { method: 'OPTIONS' });
  ok('D CORS preflight', opt.status === 204 && opt.headers.get('access-control-allow-origin') === '*');
  let r = await post(srv.base, { fn: 'getBoot', args: ['김성휘', ''] });
  ok('D getBoot (first store)', r.ok && r.r.init.store === '25377' && r.r.init.members.length >= 2, r);
  r = await post(srv.base, { fn: 'getMonth', args: [mon, ''], store: '25377' });
  ok('D getMonth: the loaded line', r.ok && r.r.rows.length === 1 && JSON.stringify(r.r.rows[0]).includes('삼각김밥'), r);
  r = await post(srv.base, { fn: 'nope', args: [] });
  ok('D unknown function refused', !r.ok && /알 수 없는/.test(r.err), r);
  r = await post(srv.base, '{bad json');
  ok('D bad JSON answered', r.ok === false, r);
  r = await post(srv.base, { fn: 'getBoot', args: ['', ''], store: '31949' });
  ok('D 두왕: its sheets appear', r.ok && r.r.init.store === '31949', r);
  // BGF: 둘리 has its password (BGF_PW), the import runs through the host's fetch bridge
  r = await post(srv.base, { fn: 'refreshNow', args: [], store: '25377' });
  ok('D refreshNow imports from BGF', r.ok && BGF.logins >= 1 && BGF.calls.includes('/stgj020/search'), [r, BGF.calls]);
  r = await post(srv.base, { fn: 'getMonth', args: [thisMon, ''], store: '25377' });
  const names = r.ok ? JSON.stringify(r.r.rows) : '';
  ok('D the imported lines are there', names.includes('둘리 김밥') && names.includes('둘리 우유') && !names.includes('두왕'), r.ok ? r.r.rows.length : r);
  // many calls at once: one at a time, all answered
  const many = await Promise.all(Array.from({ length: 12 }, (_, i) => post(srv.base, { fn: 'getMonth', args: [i % 2 ? mon : thisMon, ''], store: '25377' })));
  ok('D 12 calls at once all answered', many.every(x => x.ok), many.filter(x => !x.ok));
  // a slow BGF: 두왕's first refreshNow (login + 2 searches + details, 400 ms each) holds the script thread ~2 s on BGF.
  // Reads (getMonth / getBoot, NEST_FNS) asked meanwhile are answered inside it, in the thread's second context; a call that is not
  // one of them (a second refreshNow, of the other store) waits its turn, and /api/stats names refreshNow as what it waited behind
  const hoTok = (await post(srv.base, { fn: 'login', args: ['김성휘', '0000'], store: '25377' })).r.token;   // 관리자 names have the default password
  BGF.delay = 400;
  const t1 = Date.now();
  const slow = post(srv.base, { fn: 'refreshNow', args: [], store: '31949' });
  await sleep(500);
  const t2 = Date.now();
  const waits = post(srv.base, { fn: 'refreshNow', args: [], store: '25377' });
  const jn0 = BGF.calls.filter(c => c === '/stjs070/getJnlData').length;
  const [gm1, gb1, gh1] = await Promise.all([post(srv.base, { fn: 'getMonth', args: [thisMon, ''], store: '25377' }), post(srv.base, { fn: 'getBoot', args: ['김성휘', ''], store: '25377' }),
    post(srv.base, { fn: 'getHandover', args: [thisMon, false, '김성휘', hoTok], store: '25377' })]);
  const tRead = Date.now() - t2, jn1 = BGF.calls.filter(c => c === '/stjs070/getJnlData').length;
  const sr = await slow, tSlow = Date.now() - t1, aw = await waits;
  BGF.delay = 0;
  ok('D a slow BGF read: refreshNow still imports (and its lines are saved)', sr.ok && BGF.calls.filter(c => c === '/stgj020/search').length >= 4 && tSlow > 1500, [sr, tSlow]);
  ok('D getHandover (NEST_FNS): the list kept by the import (hoRefresh_) is answered while BGF is slow, without asking BGF',
    gh1.ok && gh1.r.list.length === 1 && gh1.r.list[0].no === '8426' && jn1 === jn0 && Date.now() - t2 < tSlow, [gh1, jn0, jn1]);
  r = await post(srv.base, { fn: 'getMonth', args: [thisMon, ''], store: '31949' });
  ok('D the import that ran while reads were answered saved 두왕\'s line', r.ok && JSON.stringify(r.r.rows).includes('두왕 김밥'), r);
  ok('D a slow BGF read does not hold up getMonth / getBoot (answered while it waits, right data)', tRead < tSlow - 700 &&
    gm1.ok && JSON.stringify(gm1.r.rows).includes('둘리 김밥') && gb1.ok && gb1.r.init.store === '25377', [tRead, tSlow, gm1.ok, gb1.ok]);
  r = await (await fetch(srv.base + '/api/stats')).json();
  const bl = (r.blocked || []).find(x => x.fn === 'refreshNow'), nb = (r.blocked || []).find(x => x.fn === 'getMonth' || x.fn === 'getBoot');
  ok('D stats: a call that waited over 1 s names what held the thread (blocked[]), a nested read is not blocked',
    aw.ok && bl && bl.waitMs > 1000 && bl.blockedBy.includes('refreshNow') && !nb, [r.blocked, aw]);
  ok('D stats: netMs / reqs count the time and number of outgoing requests of refreshNow (recent + since start)',
    r.recent.refreshNow && r.recent.refreshNow.netMs > 400 && r.recent.refreshNow.reqs >= 4 && r.fns.refreshNow.netMs > 400 && r.recent.getMonth.reqs === 0, [r.recent.refreshNow, r.fns.refreshNow]);
  // the old /exec page and google.script.run
  const page = await fetch(srv.base + '/exec?stay=1');
  const html = await page.text();
  ok('D /exec?stay=1 serves the page with google.script.run', page.status === 200 && html.includes('window.google={script:') && html.includes('<title>직원 취식 목록</title>') && html.length > 50000, [page.status, html.length]);
  const move = await (await fetch(srv.base + '/exec')).text();
  ok('D /exec: the Move page', /<title>/.test(move) && move.length > 200, move.slice(0, 200));
  r = await post(srv.base, { fn: 'api', args: ['25377', 'getMonth', [mon, '']] }, '/gsr');
  ok('D google.script.run api()', r.ok && JSON.stringify(r.r.rows).includes('삼각김밥'), r);
  r = await post(srv.base, { fn: 'doPost', args: [] }, '/gsr');
  ok('D google.script.run: doPost not reachable', !r.ok && /not found/.test(r.err), r);
  r = await post(srv.base, { fn: 'checkAccess_', args: [] }, '/gsr');
  ok('D google.script.run: private functions not reachable', !r.ok, r);
  r = await (await fetch(srv.base + '/api/backup')).json();
  ok('D backup export: every sheet, no secrets', r.ok && r.r.sheets.length >= 9 && r.r.props.VER && !r.r.props.BGF_PW && !r.r.props.PW_SALT && !Object.keys(r.r.props).some(k => /KEY|SALT|_PW/.test(k)) &&
    JSON.stringify(r.r.sheets.find(x => x.name === '폐기목록').display[1]) === JSON.stringify(lineShown), r.ok ? Object.keys(r.r.props) : r);
  const viaCaddy = await fetch(srv.base + '/api/backup', { headers: { 'X-Forwarded-For': '1.2.3.4' } });
  ok('D backup export refused through Caddy', viaCaddy.status === 404);
  await post(srv.base, { fn: 'zzMadeUp', args: [], store: '25377' });
  r = await (await fetch(srv.base + '/api/stats')).json();
  ok('D stats', r.ok && r.calls > 10 && r.mode === 'local', r);
  ok('D stats: ready and memory', r.ready === true && r.mem && r.mem.rssMb > 0 && r.mem.heapMb > 0, [r.ready, r.mem]);
  const hl = await fetch(srv.base + '/api/health'), hb = await hl.json();
  ok('D /api/health: 200 and ready', hl.status === 200 && hb.ok && hb.ready && hb.mode === 'local' && hb.uptime >= 0, [hl.status, hb]);
  ok('D stats: a made-up function name is not listed', r.fns && !('zzMadeUp' in r.fns), r.fns);
  const gm = r.fns && r.fns.getMonth;
  ok('D stats: time per function (n, avg / max ms, queue wait), no arguments', gm && gm.n >= 2 && gm.maxMs >= gm.avgMs && gm.avgMs >= gm.waitMs && gm.waitMs >= 0 && gm.slow === 0 &&
    !JSON.stringify(r.fns).includes(thisMon), r.fns);
  ok('D stats: recent (last 20 min) per function, and netMs (time on outgoing requests) in both', r.recent && r.recent.getMonth && r.recent.getMonth.n >= 2 && r.recent.getMonth.netMs === 0 && gm.netMs === 0, [r.recent, gm]);
  // a restart keeps everything (the stores are fsynced before each answer)
  await srv.stop();
  // while it is stopped: 두왕's SHEETS mark removed (as before its sheets were made) and 둘리's live gate opened (LIVE_AT)
  { const e3 = createGasEnv({ dataDir: DATA, appDir: APP, serverFiles: SERVER_FILES });
    e3.run(ctx => { const p = ctx.PropertiesService.getScriptProperties(); p.deleteProperty('SHEETS_31949'); p.deleteProperty('LIVE_AT'); });
    e3.close(); }
  // config.json `props`: set at the start only while the property is not there (VER is there already)
  srv = await startServer(DATA, Object.assign({}, cfg, { props: { 'SHARE_gs-sinjeong': { from: '박하나', to: '최두리' }, TEXT_X: 'abc', VER: 'zz' } }));
  r = await (await fetch(srv.base + '/api/backup')).json();
  ok('D config props: new ones set (an object as JSON), an existing one kept', r.ok && r.r.props['SHARE_gs-sinjeong'] === '{"from":"박하나","to":"최두리"}' && r.r.props.TEXT_X === 'abc' && r.r.props.VER !== 'zz', r.ok ? r.r.props : r);
  await srv.stop();
  srv = await startServer(DATA, Object.assign({}, cfg, { props: { TEXT_X: 'other' } }));
  r = await (await fetch(srv.base + '/api/backup')).json();
  ok('D ... they stay when the config no longer has them, and a changed config value changes nothing', r.ok && r.r.props.TEXT_X === 'abc' && !!r.r.props['SHARE_gs-sinjeong'], r.ok ? r.r.props : r);
  await srv.stop();
  srv = await startServer(DATA, Object.assign({}, cfg, { propsReplace: { 'SHARE_gs-sinjeong': { from: '박하나', to: '최두리', n: 2 } } }));
  r = await (await fetch(srv.base + '/api/backup')).json();
  ok('D config propsReplace: replaces the value that is there, the others stay', r.ok && r.r.props['SHARE_gs-sinjeong'] === '{"from":"박하나","to":"최두리","n":2}' && r.r.props.TEXT_X === 'abc', r.ok ? r.r.props : r);
  await srv.stop();
  srv = await startServer(DATA, cfg);
  // 둘리's refreshNow holds the thread on a slow BGF (500 ms a request); 두왕's getBoot asked meanwhile is handed over as a read,
  // reaches store setup (storeSheets_: no SHEETS mark), is refused before it changes anything and goes back in line
  BGF.delay = 500;
  const imp = post(srv.base, { fn: 'refreshNow', args: [], store: '25377' }).then(x => Object.assign(x, { at: Date.now() }));
  await sleep(250);
  r = await post(srv.base, { fn: 'getBoot', args: ['', ''], store: '31949' });
  const tBoot = Date.now(), ri = await imp;
  BGF.delay = 0;
  await sleep(100);
  ok('D a read that would set up a store, asked during a BGF read, is sent back and answered right after it',
    ri.ok && r.ok && r.r.init.store === '31949' && tBoot >= ri.at - 50 && /read getBoot sent back to the queue/.test(srv.log()), [ri.ok, r.ok, tBoot - ri.at, srv.log().slice(-600)]);
  r = await post(srv.base, { fn: 'getMonth', args: [thisMon, ''], store: '25377' });
  ok('D after a restart the imported lines are still there', r.ok && JSON.stringify(r.r.rows).includes('둘리 김밥'), r);
} finally { await srv.stop(); }
if (bad) console.log(srv.log().slice(-3000));

// ---------------- D2. the queue: a person's call goes before a background (BGF) read ----------------
{
  const q = Object.create(Script.prototype), now = Date.now();
  const e = (name, bg, age = 0) => ({ job: { name, bg }, at: now - age });
  q.queue = [e('refresh1', true), e('liveTick', true), e('getMonth', false), e('refresh2', true), e('setTag', false)];
  const order = [];
  while (q.queue.length) order.push(q.next().job.name);
  ok('D2 queue: calls people wait for first, background reads after them, each group in arrival order', order.join() === 'getMonth,setTag,refresh1,liveTick,refresh2', order);
  q.queue = [e('refresh1', true, 25000), e('getMonth', false), e('setTag', false)];
  ok('D2 queue: a background read that waited over 20 s goes first', q.next().job.name === 'refresh1');
  q.queue = [e('a', true), e('b', true)];
  ok('D2 queue: only background reads queued: oldest first', q.next().job.name === 'a');
}

// ---------------- D3. a read handed over as the thread stops waiting is still answered (script-worker.mjs nestPort listener) ----------------
{
  Object.assign(CFG, { data: path.join(TMP, 'd3'), appDir: APP, serverDir: APP });
  const s = new Script({ ownerEmail: 'o@x' });
  for (let i = 0; i < 200 && !s.ready; i++) await sleep(25);
  // as when the thread's request timed out while the host still waited on it: the call ended, then the read reached nestPort
  const job = { type: 'admin', expr: '6 * 7', id: 99999 };
  const got = await new Promise((resolve) => {
    s.nested = { job, resolve, at: Date.now() };
    s.nestPort.postMessage(job);
    setTimeout(() => resolve({ err: 'not answered in 5 s' }), 5000);
  });
  s.nested = null;
  ok('D3 a read handed to the script thread after its call ended is answered', got.r === 42 && !got.err, got);
  await s.close();
}

// ---------------- D4. loading speed: getPage from the host, keep warm, one 인수인계 read per store ----------------
{
  const scriptSays = (args) => {   // the same call through Code.gs doPost
    const env = createGasEnv({ dataDir: null, appDir: APP, serverFiles: SERVER_FILES });
    try { return env.run(ctx => ctx.doPost({ postData: { contents: JSON.stringify(Object.assign({ fn: 'getPage' }, args)) } }).getContent()); } finally { env.close(); }
  };
  let s = await startServer(DATA, cfg);
  try {
    const raw = async (body) => (await fetch(s.base + '/api', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) })).text();
    const hash = JSON.parse(await raw({ fn: 'getPage', args: [''] })).r.hash;
    for (const [what, args] of [['no hash', { args: [''] }], ['no args', {}], ['an old hash', { args: ['old'] }], ['the current hash', { args: [hash] }]]) {
      const got = await raw(Object.assign({ fn: 'getPage' }, args));
      ok('D4 getPage from the host = the script\'s answer, byte for byte: ' + what, got === scriptSays(args), [got.length, got.slice(0, 80)]);
    }
    const st = await (await fetch(s.base + '/api/stats')).json();
    ok('D4 getPage is counted, never queued', st.fns.getPage.n === 5 && st.fns.getPage.waitMs === 0, st.fns.getPage);
  } finally { await s.stop(); }
  {   // the page file changes (a deploy): the next call sees it
    const dir = fs.mkdtempSync(path.join(TMP, 'app-')), was = CFG.appDir;
    CFG.appDir = dir;
    try {
      fs.writeFileSync(path.join(dir, 'Index.html'), '<p>하나</p>');
      const a = JSON.parse(getPageFast('{"fn":"getPage","args":[""]}')).r;
      fs.writeFileSync(path.join(dir, 'Index.html'), '<p>둘둘</p> ');
      const b = JSON.parse(getPageFast(JSON.stringify({ fn: 'getPage', args: [a.hash] }))).r;
      ok('D4 a changed page file gives the new page and hash', a.html === '<p>하나</p>' && b && b.html === '<p>둘둘</p> ' && b.hash !== a.hash, [a, b]);
      ok('D4 only getPage is taken by the host', getPageFast('{"fn":"getBoot"}') === null && getPageFast('{bad') === null);
    } finally { CFG.appDir = was; }
  }
  // keep warm, on the script's own stores: what getBoot reads is built, nothing written, no BGF
  {
    const env = createGasEnv({ dataDir: DATA, appDir: APP, serverFiles: SERVER_FILES });
    try {
      const props = JSON.stringify(env.run(ctx => ctx.PropertiesService.getScriptProperties().getProperties()));
      const id = env.run(ctx => ctx.warm_(0), { nested: true });
      const key = env.run(ctx => { const st = ctx.storeById_(id); return ctx.inStore_(st, () => 'mo|' + id + '|' + ctx.getInitData_().months[0] + '|' + ctx.version_()); });
      ok('D4 warm_: the newest month of the store is in the cache after it', !!id && env.cache.get(key) !== null && !env.refused(), [id, key]);
      ok('D4 warm_: wrote nothing', JSON.stringify(env.run(ctx => ctx.PropertiesService.getScriptProperties().getProperties())) === props);
      env.run(ctx => ctx.PropertiesService.getScriptProperties().setProperty('FROZEN', '1'));
      ok('D4 warm_: nothing while frozen', env.run(ctx => ctx.warm_(0), { nested: true }) === '');
      env.run(ctx => ctx.PropertiesService.getScriptProperties().deleteProperty('FROZEN'));
    } finally { env.close(); }
  }
  s = await startServer(DATA, Object.assign({}, cfg, { warmMs: 100, noTriggers: true }));
  try {
    const asked = BGF.calls.length;
    await sleep(1200);
    const st = await (await fetch(s.base + '/api/stats')).json();
    ok('D4 keep warm runs by itself, is counted, asks BGF nothing', st.fns.warm && st.fns.warm.n >= 3 && st.fns.warm.err === 0 && BGF.calls.length === asked && !/warm failed/.test(s.log()), [st.fns.warm, s.log().slice(-400)]);
  } finally { await s.stop(); }
  // liveTick on the VM: the trigger's run hands the stores back and the host queues one 인수인계 read for each
  {
    const env = createGasEnv({ dataDir: DATA, appDir: APP, serverFiles: SERVER_FILES });
    let uid;
    try {
      uid = env.triggers().find(t => t.fn === 'liveTick').uid;
      env.run(ctx => { const p = ctx.PropertiesService.getScriptProperties(); Object.keys(p.getProperties()).filter(k => /^LIVE_AT/.test(k)).forEach(k => p.deleteProperty(k)); });
    } finally { env.close(); }
    const sched = {}; sched[uid] = { last: 1 };
    for (const t of Object.keys(JSON.parse(fs.readFileSync(path.join(DATA, 'sched.json'), 'utf8') || '{}'))) if (t !== uid) sched[t] = { day: day(0) };
    fs.writeFileSync(path.join(DATA, 'sched.json'), JSON.stringify(sched));
  }
  s = await startServer(DATA, cfg);
  try {
    let st = null;
    for (let i = 0; i < 150; i++) {
      st = await (await fetch(s.base + '/api/stats')).json();
      if (st.fns['trigger:hoRefresh'] && st.fns['trigger:hoRefresh'].n >= 2) break;
      await sleep(100);
    }
    const h = st.fns['trigger:hoRefresh'], rt = st.recent['trigger:liveTick'], rh = st.recent['trigger:hoRefresh'];
    ok('D4 liveTick, then one 인수인계 call per store with a 전산 password', st.fns['trigger:liveTick'] && st.fns['trigger:liveTick'].n === 1 && h && h.n === 2 && h.err === 0, [st.fns, s.log().slice(-600)]);
    // login (2) + the two slip searches; then 인수인계 of the store just read (its login is kept) and of the other (login + 1)
    ok('D4 the import itself reads no 인수인계: that is the later call, also for the store just read', rt.reqs === 4 && rh.reqs === 4, [rt, rh]);
  } finally { await s.stop(); }
  // the host's side: a store waits in the queue once; a failed one does not stop the next
  {
    const jobs = [], open = [];
    const fake = { triggers: [{ uid: 'l', fn: 'liveTick', kind: 'minutes', every: 5 }], call: (job) => { jobs.push(job); return job.type === 'trigger' ? Promise.resolve({ r: ['a', 'b'] }) : new Promise(res => open.push(res)); } };
    let clock = 1000000;
    const sc = new Scheduler(fake, path.join(TMP, 'sched-ho.json'), () => {}, () => clock);
    sc.tick(); clock += 5 * 60000; sc.tick(); await sleep(5);
    const queued = () => jobs.filter(j => j.type === 'ho').map(j => j.store).join();
    ok('D4 queued in turn as background work', queued() === 'a,b' && jobs.every(j => j.bg), jobs);
    clock += 5 * 60000; sc.tick(); await sleep(5);
    ok('D4 a store still waiting is not queued again', queued() === 'a,b', queued());
    open.shift()({ err: 'boom' }); await sleep(5);
    clock += 5 * 60000; sc.tick(); await sleep(5);
    ok('D4 after a failed one its store is queued again, the other still waits', queued() === 'a,b,a', queued());
    fake.closing = true;
    open.splice(0).forEach(res => res({})); await sleep(5);
    clock += 5 * 60000; sc.tick(); await sleep(5);
    ok('D4 nothing more is queued while the service stops', queued() === 'a,b,a', queued());
  }
}

// ---------------- E. the trigger scheduler ----------------
{
  const calls = [];
  let clock = new Date(day(0) + 'T10:00:00+09:00').getTime();
  const fake = { triggers: [{ uid: 'n', fn: 'nightly', kind: 'daily', hour: 0, minute: 1 }, { uid: 'l', fn: 'liveTick', kind: 'minutes', every: 5 }], call: async (job) => { calls.push(job.fn); return job.fn === 'nightly' ? { err: 'boom' } : {}; } };
  const failed = [];
  const sc = new Scheduler(fake, path.join(TMP, 'sched.json'), (fn, err) => failed.push(fn + ':' + err), () => clock);
  sc.tick(); await sleep(5);
  ok('E first seen at 10:00: nothing runs yet', calls.length === 0, calls);
  clock += 5 * 60000; sc.tick(); await sleep(5);
  ok('E every 5 minutes', calls.join() === 'liveTick', calls);
  clock += 60000; sc.tick(); await sleep(5);
  ok('E not twice within 5 minutes', calls.join() === 'liveTick', calls);
  clock = new Date(day(-1) + 'T00:01:30+09:00').getTime(); sc.tick(); await sleep(5);
  ok('E nightly at 00:01 the next day, its failure reported', calls.filter(f => f === 'nightly').length === 1 && failed.join() === 'nightly:boom', [calls, failed]);
  clock += 20000; sc.tick(); await sleep(5);
  ok('E nightly once a day', calls.filter(f => f === 'nightly').length === 1, calls);
  const sc2 = new Scheduler(fake, path.join(TMP, 'sched.json'), () => {}, () => clock + 30000);
  sc2.tick(); await sleep(5);
  ok('E a restart remembers what ran', calls.filter(f => f === 'nightly').length === 1, calls);
  fake.triggers = [];
  sc2.tick();
  ok('E a deleted trigger is forgotten', Object.keys(JSON.parse(fs.readFileSync(path.join(TMP, 'sched.json'), 'utf8'))).length === 0);
}

// ---------------- F. proxy mode (before the move): everything goes to Apps Script ----------------
{
  const seen = [];
  const up = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seen.push(req.method + ' ' + req.url);
      if (req.method === 'POST') { res.writeHead(302, { Location: '/echo?b=' + encodeURIComponent(Buffer.concat(chunks).toString('utf8')) }); res.end(); return; }   // Apps Script answers POST with a redirect
      const b = new URL(req.url, 'http://x').searchParams.get('b');
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, r: JSON.parse(b) }));
    });
  });
  await new Promise(r => up.listen(0, '127.0.0.1', r));
  const upstream = 'http://127.0.0.1:' + up.address().port + '/exec';
  const pd = path.join(TMP, 'proxy');
  fs.mkdirSync(pd);
  const ps = await startServer(pd, Object.assign({}, cfg, { upstream }));
  try {
    const ping = await (await fetch(ps.base + '/api/ping')).json();
    ok('F ping: proxy mode', ping.mode === 'proxy', ping);
    const r = await post(ps.base, { fn: 'getMonth', args: ['2026-11', ''], store: '25377', dev: 'k' });
    ok('F a call goes to Apps Script unchanged', r.ok && r.r.fn === 'getMonth' && r.r.dev === 'k' && seen[0] === 'POST /exec' && /^GET \/echo/.test(seen[1]), [r, seen]);
    const g = await fetch(ps.base + '/exec?allow=a&s=b', { redirect: 'manual' });
    ok('F /exec redirects to Apps Script', g.status === 302 && g.headers.get('location') === upstream + '?allow=a&s=b', [g.status, g.headers.get('location')]);
    up.close();
    const r2 = await post(ps.base, { fn: 'getInit', args: [] });
    ok('F Apps Script down: a clear answer', r2.ok === false && /닿지 못했어요/.test(r2.err), r2);
  } finally { await ps.stop(); }
}

// ---------------- G. mail through the Apps Script relay: the VM's signature checked by Code.gs itself (tests/mock.js) ----------------
{
  const M = createRequire(import.meta.url)('../tests/mock.js');
  const MK = 'ef'.repeat(32);
  M.props.MAIL_KEY = MK;
  const up = http.createServer((req, res) => {
    const c = [];
    req.on('data', d => c.push(d));
    req.on('end', () => {
      M.sandbox.__body = Buffer.concat(c).toString('utf8');
      const out = M.exec('doPost({ postData: { contents: __body } })').text;
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(out);
    });
  });
  await new Promise(r => up.listen(0, '127.0.0.1', r));
  const upstream = 'http://127.0.0.1:' + up.address().port + '/exec';
  const n0 = M.log.mail.length;
  const ml = new Mailer({ mailRelay: MK, upstream, ownerEmail: 'o@x' });
  ok('G the mailer picks the relay without smtp', ml.way === 'relay');
  ml.send({ to: 'o@x', subject: '[직원 취식 목록] 접근 요청: 새 직원', body: '허용하려면 누르세요:\nhttps://vm/exec?allow=1' });
  for (let i = 0; i < 50 && ml.sent + ml.failed === 0; i++) await sleep(50);
  ok('G a VM mail goes out through Code.gs vmMail', ml.sent === 1 && M.log.mail.length === n0 + 1 && /새 직원/.test(M.log.mail[n0]), [ml.sent, ml.failed, M.log.mail.slice(n0)]);
  const bad = new Mailer({ mailRelay: 'aa'.repeat(32), upstream });
  bad.send({ subject: 'x', body: 'y' });
  for (let i = 0; i < 50 && bad.sent + bad.failed === 0; i++) await sleep(50);
  ok('G a wrong relay key: refused, nothing sent', bad.failed === 1 && M.log.mail.length === n0 + 1, [bad.sent, bad.failed]);
  bad.q.length = 0;
  ok('G no smtp and no relay: no way to mail', new Mailer({}).way === '');
  up.close();
}

// ---------------- H. 사진첩: the host keeps the image files (POST /api/photo, GET /photo/…) ----------------
{
  const PH = path.join(DATA, 'photos'), keyFile = path.join(PH, '.key');
  const A = '25377', B = '31949';
  const jpg = (len, seed = 1) => { const b = Buffer.alloc(len, seed); b.set([0xff, 0xd8, 0xff, 0xe0]); b.set([0xff, 0xd9], len - 2); return b; };
  const png = len => { const b = Buffer.alloc(len, 7); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
  const webp = len => { const b = Buffer.alloc(len, 9); b.write('RIFF', 0); b.writeUInt32LE(len - 8, 4); b.write('WEBPVP8 ', 8); return b; };
  const pid = c => c.repeat(32);
  { const e4 = createGasEnv({ dataDir: DATA, appDir: APP, serverFiles: SERVER_FILES });   // the live import must run again below
    e4.run(ctx => { const p = ctx.PropertiesService.getScriptProperties(); Object.keys(p.getProperties()).filter(k => /^LIVE_AT/.test(k)).forEach(k => p.deleteProperty(k)); });
    e4.close(); }
  let s = await startServer(DATA, cfg);
  try {
    const call = (fn, args, store = A, dev) => post(s.base, { fn, args, store, dev });
    const up = async (h, orig = jpg(3000), thumb = jpg(500, 2), mid) => {
      const head = Object.assign({ store: A, member: '사진하나', token: tU, id: pid('a'), t: '튀김 시간', w: 800, h: 600, thumb: thumb.length }, mid ? { mid: mid.length } : {}, h);
      const res = await fetch(s.base + '/api/photo', { method: 'POST', body: Buffer.concat([Buffer.from(JSON.stringify(head) + '\n'), thumb, orig].concat(mid ? [mid] : [])) });
      const text = await res.text();
      try { return Object.assign(JSON.parse(text), { status: res.status }); } catch (e) { return { ok: false, err: text, status: res.status }; }
    };
    const get = (store, id, kind, q, extra = '') => fetch(s.base + '/photo/' + store + '/' + id + '/' + kind + '?' + q + extra);
    const bytes = async r => Buffer.from(await r.arrayBuffer());
    const list = async (store = A, who = '사진하나', tok = tU) => (await call('getPhotos', [who, tok], store)).r;
    const files = store => (fs.existsSync(path.join(PH, store)) ? fs.readdirSync(path.join(PH, store)).sort() : []);
    for (const st of [A, B]) for (const n of ['사진하나', '사진두리']) await call('addMember', [n], st);
    const tokenOf = async n => ((await call('setPassword', [n, '', 'pic-test'])).r || {}).token;
    const tU = await tokenOf('사진하나'), tO = await tokenOf('사진두리');

    // opening the gallery does not wait behind a BGF read (NEST_FNS)
    BGF.delay = 500;
    const n0 = BGF.calls.length, t0 = Date.now();
    const slow = call('refreshNow', []).then(x => Date.now() - t0);
    await sleep(300);
    const t1 = Date.now(), during = await list(), tRead = Date.now() - t1, tSlow = await slow;
    BGF.delay = 0;
    ok('H getPhotos is answered while a BGF read is running', during && BGF.calls.length > n0 && tSlow > 900 && tRead < tSlow - 700, [tRead, tSlow]);

    const l0 = await list();
    ok('H an empty gallery, served from the host\'s own address', l0 && l0.base === 'https://vm.test' && l0.list.length === 0, l0);
    const key = fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : '';
    ok('H the host made its photo key (32 random bytes)', /^[0-9a-f]{64}$/.test(key), key.length);

    const orig = jpg(3000, 3), thumb = jpg(500, 4);
    let r = await up({}, orig, thumb);
    const p = (r.r || {}).photo || {};
    ok('H upload: answered with the photo', r.ok && p.id === pid('a') && p.by === '사진하나' && p.n === 3000 && p.x === 'jpg' && /^e=\d+&s=[\w-]{32}$/.test(p.q), r);
    ok('H the two files are in the store\'s folder, no .tmp left', files(A).join() === pid('a') + '.jpg,' + pid('a') + '.t.jpg', files(A));
    let g = await get(A, pid('a'), 'f', p.q);
    ok('H the original comes back byte for byte, private and nosniff', g.status === 200 && (await bytes(g)).equals(orig) && g.headers.get('content-type') === 'image/jpeg' && /private/.test(g.headers.get('cache-control')) && g.headers.get('x-content-type-options') === 'nosniff' && g.headers.get('access-control-allow-origin') === '*', [g.status, [...g.headers]]);
    g = await get(A, pid('a'), 't', p.q);
    ok('H the thumbnail too', g.status === 200 && (await bytes(g)).equals(thumb), g.status);
    const at = (kind, headers, method = 'GET', extra = '') => fetch(s.base + '/photo/' + A + '/' + pid('a') + '/' + kind + '?' + p.q + extra, { method, headers });
    const tag = (await at('f')).headers.get('etag');
    g = await at('f', { 'If-None-Match': tag });
    ok('H the same picture again: 304, no body', tag === '"' + pid('a') + '-f-3000"' && g.status === 304 && (await bytes(g)).length === 0, [tag, g.status]);
    ok('H the thumbnail has its own tag', (await at('t', { 'If-None-Match': tag })).status === 200);
    g = await at('f', {}, 'HEAD');
    ok('H HEAD: the headers alone', g.status === 200 && g.headers.get('content-length') === '3000' && (await bytes(g)).length === 0, [g.status, [...g.headers]]);
    ok('H HEAD needs the signature too', (await fetch(s.base + '/photo/' + A + '/' + pid('a') + '/f', { method: 'HEAD' })).status === 403);
    g = await at('f', { 'If-None-Match': tag }, 'GET', '&dl=1&n=x');
    ok('H 저장 is always the whole file', g.status === 200 && !g.headers.get('etag') && (await bytes(g)).equals(orig), g.status);
    g = await fetch(s.base + '/api/photo', { method: 'POST', body: Buffer.alloc(7 * 1024 * 1024) });
    ok('H a body over the limit is refused by its length', g.status === 413 && /너무 커요/.test(await g.text()), g.status);
    g = await get(A, pid('a'), 'f', p.q, '&dl=1&n=' + encodeURIComponent('튀김\r\n/시간\\표'));
    const cd = g.headers.get('content-disposition') || '';
    const name = decodeURIComponent((cd.split("filename*=UTF-8''")[1] || '').split(';')[0]);
    ok('H 저장: an attachment named after the title, path and line breaks removed', g.status === 200 && /^attachment/.test(cd) && name.endsWith('.jpg') && name.includes('튀김') && !/[\r\n\/\\]/.test(name), cd);

    // signed links
    const q = new URLSearchParams(p.q);
    const sign = (store, id, exp) => 'e=' + exp + '&s=' + createRequire(import.meta.url)('crypto').createHmac('sha256', key).update('get|' + store + '|' + id + '|' + exp).digest('base64url').slice(0, 32);
    ok('H no signature, or a changed one, is refused', (await get(A, pid('a'), 'f', '')).status === 403 && (await get(A, pid('a'), 'f', 'e=' + q.get('e') + '&s=' + 'A'.repeat(32))).status === 403);
    ok('H a longer life pasted on the link is refused', (await get(A, pid('a'), 'f', 'e=' + (Number(q.get('e')) + 43200000) + '&s=' + q.get('s'))).status === 403);
    ok('H an expired signature is refused', (await get(A, pid('a'), 'f', sign(A, pid('a'), Date.now() - 1000))).status === 403);
    ok('H a valid link to a file that is not there: 404', (await get(A, pid('f'), 'f', sign(A, pid('f'), Date.now() + 3600000))).status === 404);
    ok("H our link does not open under the other store", (await get(B, pid('a'), 'f', p.q)).status === 403);
    const trav = await Promise.all(['/photo/..%2F..%2Fdata/' + pid('a') + '/f?' + p.q, '/photo/' + A + '/..%2F.key/f?' + p.q, '/photo/' + A + '/.key/f?' + p.q, '/photos/.key'].map(u => fetch(s.base + u).then(async x => [x.status, (await x.text()).includes(key)])));
    ok('H no path leaves the gallery or shows the key', trav.every(([st, leak]) => st >= 400 && !leak), trav);

    // the other store
    ok('H the other store does not list it', (await list(B)).list.length === 0);
    r = await call('deletePhoto', [pid('a'), true, '사진하나', tU], B);
    ok('H the other store can\'t delete it by id', !r.ok && (await list()).list.length === 1, r);
    r = await up({ store: B, id: pid('b'), t: '두왕' }, png(2000));
    ok('H the other store\'s upload lands in its own folder (png)', r.ok && r.r.photo.x === 'png' && files(B).join() === pid('b') + '.png,' + pid('b') + '.t.jpg' && files(A).length === 2 && (await list()).list.length === 1, [r, files(B)]);
    r = await up({ id: pid('c'), t: '' }, webp(2000));
    ok('H webp is taken too', r.ok && r.r.photo.x === 'webp', r);

    // a retried upload
    r = await up({}, jpg(3000, 99), jpg(500, 98));
    ok('H the same id again is a dup: one photo, the first files kept', r.ok && (await list()).list.filter(x => x.id === pid('a')).length === 1 && fs.readFileSync(path.join(PH, A, pid('a') + '.jpg')).equals(orig), r);

    // refused uploads leave nothing behind
    const was = [files(A).join(), (await list()).list.length];
    const bad = [
      ['too big', {}, jpg(5 * 1024 * 1024 + 1)], ['thumbnail too big', {}, jpg(2000), jpg(300 * 1024 + 1)], ['body too big', {}, jpg(7 * 1024 * 1024)],
      ['not an image', {}, Buffer.from('<svg onload=alert(1)></svg>'.repeat(20))], ['thumbnail not a jpeg', {}, jpg(2000), png(500)],
      ['wrong password', { token: 'nope' }], ['unknown name', { member: '없는사람', token: '' }], ['unknown store', { store: '99999' }],
      ['path in the store id', { store: '../25377' }], ['path in the photo id', { id: '../../.key' }], ['thumb length past the body', { thumb: 10 ** 7 }]
    ];
    for (const [why, h, o, t] of bad) {
      r = await up(Object.assign({ id: pid('d') }, h), o, t).catch(e => ({ ok: false, err: String(e) }));
      ok('H refused: ' + why, r.ok === false, r);
    }
    ok('H ... none of them left a file or a row', files(A).join() === was[0] && (await list()).list.length === was[1] && !fs.existsSync(path.join(PH, '..', '25377.jpg')), [files(A), was]);
    r = await up({ id: pid('d'), token: 'nope' });
    ok('H a wrong password answers with the [비밀번호] error the page knows', /^\[비밀번호\]/.test(r.err), r);
    r = await (await fetch(s.base + '/api/photo', { method: 'POST', body: 'not json\nxx' })).json();
    ok('H a broken header is answered', r.ok === false, r);

    // rename / delete / restore
    r = await call('deletePhoto', [pid('a'), true, '사진두리', tO]);
    ok('H another worker can\'t delete it', !r.ok, r);
    r = await call('setPhotoTitle', [pid('a'), '새 이름', '사진하나', tU]);
    ok('H rename by the uploader', r.ok && r.r.t === '새 이름', r);
    r = await call('deletePhoto', [pid('a'), true, '사진하나', tU]);
    ok('H delete: off the list, files kept for 되돌리기', r.ok && !r.r.list.some(x => x.id === pid('a')) && files(A).includes(pid('a') + '.jpg'), r);
    r = await call('deletePhoto', [pid('a'), false, '사진하나', tU]);
    ok('H restore', r.ok && r.r.list.some(x => x.id === pid('a')), r);

    // the mid-size copy (1600 px), which the viewer shows while the whole picture is still coming
    const big = jpg(9000, 21), small = jpg(500, 22), half = jpg(1200, 23);
    r = await up({ id: pid('1'), t: '가격표' }, big, small, half);
    const pm = (r.r || {}).photo || {};
    ok('H upload with a mid-size copy: three files, the answer says m', r.ok && pm.m === true && pm.n === 9000 && files(A).includes(pid('1') + '.m.jpg') && fs.readFileSync(path.join(PH, A, pid('1') + '.jpg')).equals(big), [r, files(A)]);
    g = await get(A, pid('1'), 'm', pm.q);
    ok('H the mid-size copy comes back byte for byte, with its own tag', g.status === 200 && (await bytes(g)).equals(half) && g.headers.get('etag') === '"' + pid('1') + '-m-1200"' && g.headers.get('content-type') === 'image/jpeg', [g.status, [...g.headers]]);
    ok('H ...only with a good link', (await get(A, pid('1'), 'm', '')).status === 403);
    let lm = await list();
    ok('H getPhotos: mid taken here, m per picture (an upload without it has none)', lm.mid === true && lm.list.find(x => x.id === pid('1')).m === true && lm.list.find(x => x.id === pid('a')).m === false, lm);
    const pa = lm.list.find(x => x.id === pid('a'));
    ok('H no mid-size copy: 404', (await get(A, pid('a'), 'm', pa.q)).status === 404);
    const before = [files(A).join(), lm.list.length];
    for (const [why, h, m] of [['mid not a jpeg', {}, png(900)], ['mid too big', {}, jpg(1024 * 1024 + 1)], ['mid length past the body', { mid: 10 ** 6 }, jpg(900)], ['negative mid length', { mid: -5 }, jpg(900)]]) {
      r = await up(Object.assign({ id: pid('2') }, h), jpg(2000), jpg(500), m).catch(e => ({ ok: false, err: String(e) }));
      ok('H refused: ' + why, r.ok === false, r);
    }
    ok('H ... none of them left a file or a row', files(A).join() === before[0] && (await list()).list.length === before[1], files(A));

    // pictures uploaded without one get it later
    const addMid = async (h, mid = jpg(1100, 31)) => {
      const head = Object.assign({ store: A, member: '사진하나', token: tU, id: pid('a'), midOnly: true, mid: mid.length }, h);
      return (await fetch(s.base + '/api/photo', { method: 'POST', body: Buffer.concat([Buffer.from(JSON.stringify(head) + '\n'), mid]) })).json();
    };
    const mFile = path.join(PH, A, pid('a') + '.m.jpg');
    for (const [why, h, m] of [['another worker', { member: '사진두리', token: tO }], ['a wrong password', { token: 'nope' }], ['an unknown id', { id: pid('3') }], ['the other store', { store: B }], ['not a jpeg', {}, png(900)], ['too big', {}, jpg(1024 * 1024 + 1)], ['a wrong length', { mid: 5 }]]) {
      r = await addMid(h, m);
      ok('H a late mid-size copy refused: ' + why, r.ok === false && !fs.existsSync(mFile), r);
    }
    r = await up({ member: '사진두리', token: tO }, jpg(3000, 3), jpg(500, 4), jpg(1100, 32));
    ok('H ...and not slipped in by another worker\'s retry of the same id', r.ok && !fs.existsSync(mFile), r);
    r = await addMid({});
    ok('H the uploader adds it: written, the picture untouched', r.ok && fs.readFileSync(mFile).equals(jpg(1100, 31)) && fs.readFileSync(path.join(PH, A, pid('a') + '.jpg')).equals(orig) && (await list()).list.find(x => x.id === pid('a')).m === true, r);
    r = await addMid({}, jpg(1100, 33));
    ok('H a second one does not replace it', r.ok && fs.readFileSync(mFile).equals(jpg(1100, 31)), r);
    ok('H no .tmp left', !fs.readdirSync(PH).concat(files(A)).some(f => f.endsWith('.tmp')), fs.readdirSync(PH));

    // at most 4 uploads are read at once: the 5th is told to wait
    const hold = [];
    for (let i = 0; i < 4; i++) {
      const h = http.request(s.base + '/api/photo', { method: 'POST', headers: { 'Content-Length': 100000 } });
      h.on('error', () => {}); h.write('{"store":"' + A + '"'); hold.push(h);
    }
    await sleep(300);
    r = await up({ id: pid('e') });
    ok('H a 5th upload at once gets 503', r.status === 503, r);
    hold.forEach(h => h.destroy());
    await sleep(300);
    r = await up({ id: pid('e') });
    ok('H ...and works once they are gone', r.ok, r);

    // PDF: the file itself as the original, page 1 as the jpg thumbnail and mid-size copy
    const pdf = len => { const b = Buffer.alloc(len, 0x20); b.write('%PDF-1.7\n', 0); b.write('%%EOF', len - 5); return b; };
    const doc = pdf(4000), dThumb = jpg(500, 41), dMid = jpg(1200, 42);
    r = await up({ id: pid('4'), t: '위생 교육', pg: 3 }, doc, dThumb, dMid);
    const dp = (r.r || {}).photo || {};
    ok('H pdf upload: answered with x pdf, three files', r.ok && dp.x === 'pdf' && dp.pg === 3 && dp.m === true && dp.n === 4000 && [pid('4') + '.pdf', pid('4') + '.t.jpg', pid('4') + '.m.jpg'].every(f => files(A).includes(f)), [r, files(A)]);
    g = await get(A, pid('4'), 'f', dp.q);
    ok('H pdf comes back byte for byte as application/pdf, private and nosniff', g.status === 200 && (await bytes(g)).equals(doc) && g.headers.get('content-type') === 'application/pdf' && /private/.test(g.headers.get('cache-control')) && g.headers.get('x-content-type-options') === 'nosniff', [g.status, [...g.headers]]);
    ok('H ...only with a good link', (await get(A, pid('4'), 'f', '')).status === 403);
    for (const [kind, want] of [['t', dThumb], ['m', dMid]]) {
      g = await get(A, pid('4'), kind, dp.q);
      ok('H pdf preview ' + kind + ' is the jpg', g.status === 200 && g.headers.get('content-type') === 'image/jpeg' && (await bytes(g)).equals(want), g.status);
    }
    g = await get(A, pid('4'), 'f', dp.q, '&dl=1&n=' + encodeURIComponent('위생 교육'));
    ok('H pdf 저장 is named .pdf', g.status === 200 && decodeURIComponent((g.headers.get('content-disposition') || '').split("filename*=UTF-8''")[1] || '').split(';')[0].endsWith('.pdf'), g.headers.get('content-disposition'));
    const pdfWas = [files(A).join(), (await list()).list.length];
    for (const [why, o, t, m] of [['pdf as the thumbnail', jpg(2000), pdf(500)], ['pdf as the mid-size copy', jpg(2000), jpg(500), pdf(900)], ['pdf mark not at the start', Buffer.concat([Buffer.from('<html>'), pdf(900)])], ['pdf too big', pdf(5 * 1024 * 1024 + 1)]]) {
      r = await up({ id: pid('5') }, o, t, m).catch(e => ({ ok: false, err: String(e) }));
      ok('H refused: ' + why, r.ok === false, r);
    }
    for (const [why, h, o] of [['a page count on a photo', { pg: 2 }, jpg(2000)], ['page count 1001', { pg: 1001 }, pdf(900)], ['page count not a whole number', { pg: 1.5 }, pdf(900)]]) {
      r = await up(Object.assign({ id: pid('5') }, h), o);
      ok('H refused: ' + why, r.ok === false, r);
    }
    r = await up({ id: pid('5'), pg: 2 }, pdf(5 * 1024 * 1024 + 1));
    ok('H a too big pdf says so', r.ok === false && /PDF가 너무 커요/.test(r.err), r);
    ok('H ... none of them left a file or a row', files(A).join() === pdfWas[0] && (await list()).list.length === pdfWas[1], files(A));

    r = await up({ id: pid('6'), pg: 1 }, Buffer.from('%PDF-1.4\n%%EOF'), jpg(500), jpg(900));
    await call('deletePhoto', [pid('6'), true, '사진하나', tU]);
    ok('H a deleted pdf keeps its file for 되돌리기', r.ok && files(A).includes(pid('6') + '.pdf'), [r, files(A)]);

    const dump2 = await (await fetch(s.base + '/api/backup')).json();
    ok('H the backup export has the list and not the key', dump2.ok && dump2.r.sheets.some(x => x.name === '갤러리') && !JSON.stringify(dump2).includes(key), dump2.ok ? dump2.r.sheets.map(x => x.name) : dump2);
    ok('H getPhotos never carries the key', !JSON.stringify(await list()).includes(key));
    await s.stop();
    const stray = path.join(PH, A, pid('9') + '.jpg.tmp');   // as a restart in the middle of an upload leaves it
    fs.writeFileSync(stray, 'half');
    { const e5 = createGasEnv({ dataDir: DATA, appDir: APP, serverFiles: SERVER_FILES });   // that deletion was over 30 days ago
      e5.run(ctx => { const sh = ctx.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('갤러리');
        sh.getDataRange().getValues().forEach((row, i) => { if (row[0] === pid('6')) sh.getRange(i + 1, 9).setValue('2020-01-01 00:00'); }); });
      e5.close(); }
    s = await startServer(DATA, cfg);
    r = await up({ id: pid('0') });
    ok('H the next upload purges it, .pdf and previews', r.ok && !files(A).some(f => f.startsWith(pid('6'))), [r, files(A)]);
    ok('H a leftover .tmp is removed at start', !fs.existsSync(stray) && fs.existsSync(path.join(PH, A, pid('a') + '.jpg')));
    g = await get(A, pid('a'), 'f', p.q);
    ok('H after a restart the key is the same and old links still work', fs.readFileSync(keyFile, 'utf8').trim() === key && g.status === 200, g.status);
  } finally { await s.stop(); }
  if (bad) console.log(s.log().slice(-2000));
  // the nightly backup copies the pictures into the backup repo (here a local bare one); backup.mjs asks port 8793
  const free = await new Promise(res => { const t = http.createServer(); t.once('error', () => res(false)); t.listen(8793, '127.0.0.1', () => t.close(() => res(true))); });
  if (!free) console.log('skip  H backup mirror: port 8793 is taken');
  else {
    const repo = path.join(TMP, 'backup.git'), work = path.join(TMP, 'backup-work');
    const git = args => new Promise(res => { let o = ''; const c = spawn('git', args); c.stdout.on('data', d => { o += d; }); c.on('exit', () => res(o)); });
    await git(['init', '-q', '--bare', '-b', 'main', repo]);
    s = await startServer(DATA, cfg, 8793);
    try {
      const run = () => new Promise(res => { let o = ''; const c = spawn(process.execPath, [path.join(HERE, 'backup.mjs')], { env: Object.assign({}, process.env, { CHWISIK_API_DATA: DATA, CHWISIK_BACKUP_DIR: work, CHWISIK_BACKUP_REPO: repo }) }); c.stdout.on('data', d => { o += d; }); c.stderr.on('data', d => { o += d; }); c.on('exit', code => res([code, o])); });
      const [code, out] = await run();
      const names = (await git(['--git-dir', repo, 'ls-tree', '-r', '--name-only', 'main'])).split('\n').filter(Boolean);
      ok('H backup: the pictures and thumbnails are pushed, no key, no .tmp', code === 0 && names.includes('photos/' + A + '/' + pid('a') + '.jpg') && names.includes('photos/' + A + '/' + pid('a') + '.t.jpg') && names.includes('photos/' + A + '/' + pid('1') + '.m.jpg') && names.includes('photos/' + B + '/' + pid('b') + '.png') && names.includes('photos/' + A + '/' + pid('4') + '.pdf') && !names.some(x => /\.key|\.tmp/.test(x)), [code, out, names]);
      const again = await run();
      ok('H backup: a second run copies nothing twice', again[0] === 0 && !/[1-9]\d* new photo files/.test(again[1]), again);
      // a picture that can't be copied must not keep the sheets out of the backup
      const stuck = path.join(DATA, 'photos', A, pid('8') + '.jpg');
      fs.mkdirSync(stuck);
      await post(s.base, { fn: 'addMember', args: ['백업확인'], store: A });
      const head = await git(['--git-dir', repo, 'rev-parse', 'main']);
      const hurt = await run();
      const dumpNow = await git(['--git-dir', repo, 'show', 'main:dump.json']);
      ok('H backup: a failing picture copy still pushes dump.json and then fails the unit', hurt[0] !== 0 && (await git(['--git-dir', repo, 'rev-parse', 'main'])) !== head && dumpNow.includes('백업확인'), hurt);
      fs.rmdirSync(stuck);
    } finally { await s.stop(); }
  }
}

bgf.close();
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* Windows may hold a file a moment */ }
console.log(bad ? bad + ' of ' + n + ' FAILED' : 'ALL ' + n + ' PASSED');
process.exit(bad ? 1 : 0);
