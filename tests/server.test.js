// Server checks without Apps Script: `node tests/server.test.js` (uses tests/mock.js).
// Covers the store plumbing: per-store sheets / properties / cache, the api() and doPost entries, the month cache,
// cross-store 근무 시간 data, BGF import per store (fake BGF), nightly, passwords. Add a case when you add server behavior.
// The test data is "today" and a few days before it, expected in one month: the clock is pinned to the 15th (Korean time,
// same time of day), or the first days of every month fail and, as CI runs this before a deploy, nothing goes live.
{
  const R = Date, k = new R(R.now() + 9 * 3600000);
  const off = R.UTC(k.getUTCFullYear(), k.getUTCMonth(), 15, k.getUTCHours(), k.getUTCMinutes(), k.getUTCSeconds(), k.getUTCMilliseconds()) - k.getTime();
  global.Date = class extends R { constructor(...a) { super(...(a.length ? a : [R.now() + off])); } static now() { return R.now() + off; } };
}
const M = require('./mock.js');
const { exec, sandbox, sheets, doc, props, cache, log, BGF, fmt } = M;
const S = sandbox;
let n = 0;
function ok(name, cond, extra) { n++; if (!cond) { console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); process.exitCode = 1; } else console.log('ok  ', name); }
const now = new Date(), day = k => fmt(new Date(now.getTime() - k * 86400000), 'KST', 'yyyy-MM-dd'), ymd = k => day(k).replace(/-/g, '');
const mon = day(1).slice(0, 7);   // yesterday's month (the test data lives there)

// ----- the spreadsheet as it is today: one store, sheets without a store part -----
const HEAD = S.HEADERS;
const items = doc.insertSheet('폐기목록'); items.cols = 19;
items.data.push(HEAD.slice());
items.data.push(['900-1', day(1), day(1) + ' 10:00:00', '삼각김밥', 'c1', '간편식', 1, 800, 800, 1200, 1200, '900', '', '', '', '', mon, '', '']);
const mem = doc.insertSheet('직원'); mem.data.push(['이름(전체)', '폐기용 이름', '메모', '비밀번호(암호)'], ['김성휘', '성휘', '', ''], ['전병훈', '병훈', '', '']);
const sh = doc.insertSheet('출근일지'); sh.data.push(S.SHIFT_HEADERS.slice());
doc.insertSheet('월별 합계'); const lg = doc.insertSheet('가져오기 기록'); lg.data.push(['실행시각', '대상 기간', '전표 수', '새 품목', '결과']);
Object.assign(props, { ACCESS_OFF: '1', BGF_PW: 'pw-a', VER: '100', LIVE_TRIGGER: '5', OCT_IMPORT: '1', OCT_APPLY: '1', OCT_APPLY2: '1', JEO_BACKFILL: '1', JEO_DIV: '31' });
log.triggers.push('liveTick', 'nightly');
exec('GRADES = {}');   // 등급 off for the older cases (their names have no password); section P turns it on

// ----- A. a page from before stores existed calls the functions directly -----
let boot = exec("getBoot('김성휘', '')");
ok('A legacy getBoot', boot.init.store === '25377' && boot.init.stores.length === 3 && boot.month.rows.length === 1 && boot.init.meOk === true, boot.init);
// 13 = the 5 sheets there were + 4 for 두왕점 + 4 for 신정중앙점
ok('A the other stores got their sheets (their shifts are read for 근무 시간)', sheets.length === 13 && props.SHEETS_31949 === '1' && props['SHEETS_gs-sinjeong'] === '1', sheets.map(s => s.name));
ok('A live info', boot.init.live.wait === '' && boot.month.store === '25377');

// ----- B. the new store: sheets appear by themselves -----
boot = exec("api('31949', 'getBoot', ['', ''])");
ok('B 두왕 sheets made', ['두왕점 폐기목록', '두왕점 직원', '두왕점 출근일지', '두왕점 월별 합계'].every(x => doc.getSheetByName(x)), sheets.map(s => s.name));
ok('B 두왕 boot empty', boot.init.store === '31949' && boot.init.members.length === 0 && boot.month.rows.length === 0 && boot.init.live.wait === 'pw', boot.init);
ok('B summary formula', /두왕점 폐기목록'!Q2:Q/.test(doc.getSheetByName('두왕점 월별 합계').data[2][0]));
let threw = ''; try { exec("api('nope', 'getBoot', ['', ''])"); } catch (e) { threw = e.message; }
ok('B unknown store refused', /없는 점포/.test(threw), threw);
exec("STORES[2].on = false");   // every store is on now: switch one off for this check
threw = ''; try { exec("api('gs-sinjeong', 'getBoot', ['', ''])"); } catch (e) { threw = e.message; }
exec("STORES[2].on = true");
ok('B a switched-off store is refused', /없는 점포/.test(threw), threw);
threw = ''; try { exec("api('31949', 'setup', [])"); } catch (e) { threw = e.message; }
ok('B api only runs listed functions', /알 수 없는/.test(threw), threw);

// ----- C. members and shifts are per store; hours cross stores -----
exec("api('31949', 'addMember', ['김성휘'])");
ok('C member only in 두왕', doc.getSheetByName('두왕점 직원').data.length === 2 && mem.data.length === 3);
const v0 = exec("api('25377', 'getMonth', ['" + mon + "', ''])").version;
exec("api('31949', 'addMember', ['박두왕'])");
ok('C other store member change keeps our version', exec("api('25377', 'getMonth', ['" + mon + "', '" + v0 + "'])") === null);
let r = exec("api('31949', 'saveShift', ['', '" + day(1) + "', '김성휘', '09:00', '15:00', '', '" + mon + "', ''])");
ok('C 두왕 shift saved', r.shifts.length === 1 && doc.getSheetByName('두왕점 출근일지').data.length === 2 && sh.data.length === 1, r.shifts);
r = exec("api('25377', 'getMonth', ['" + mon + "', '" + v0 + "'])");
ok('C our version moved with the other store shift', r && r.version !== v0 && r.others.length === 2 && r.others[0].short === '두왕점' && r.others[0].shifts.length === 1 && r.others[0].shifts[0][1] === '김성휘', r && r.others);
exec("api('25377', 'saveShift', ['', '" + day(1) + "', '김성휘', '22:00', '08:00', '', '" + mon + "', ''])");
r = exec("api('31949', 'getMonth', ['" + mon + "', ''])");
ok('C 두왕 sees 둘리 shifts as others', r.others[0].short === '둘리점' && r.others[0].shifts.length === 1 && r.shifts.length === 1, r.others);

// ----- D. month cache -----
const before = exec("api('25377', 'getMonth', ['" + mon + "', ''])");
items.data[1][3] = '바뀐 이름';   // a change that does not move the version
let again = exec("api('25377', 'getMonth', ['" + mon + "', ''])");
ok('D kept answer served', again.rows[0][3] === '삼각김밥', again.rows[0]);
again = exec("api('25377', 'getMonth', ['" + mon + "', '', true])");
ok('D fresh reads the sheet', again.rows[0][3] === '바뀐 이름', again.rows[0]);
exec("onEdit({ range: { getSheet: function () { return { getName: function () { return '폐기목록'; } }; } } })");
ok('D onEdit moves the version', exec("api('25377', 'getMonth', ['" + mon + "', '" + before.version + "'])") !== null);
exec("onEdit({})");   // a bad event does nothing

// ----- E. tagging stays in its store -----
doc.getSheetByName('두왕점 폐기목록').data.push(['900-1', day(1), day(1) + ' 11:00:00', '도시락', 'c2', '간편식', 1, 3000, 3000, 4500, 4500, '900', '', '', '', '', mon, '', '']);
exec("onEdit({ range: { getSheet: function () { return { getName: function () { return '두왕점 폐기목록'; } }; } } })");
const vE = exec("api('25377', 'getMonth', ['" + mon + "', ''])");
ok('E 두왕 untagged line is 두왕 미등록 in 둘리 others', vE.others[0].eat.rows.length === 0 && vE.others[0].eat.todo[0] === 1 && vE.others[0].eat.todo[1] === 3000, vE.others[0].eat);
r = exec("api('31949', 'setTag', [2, '900-1', '취식', '김성휘', '" + mon + "', '', '김성휘', ''])");
ok('E tag written in 두왕 only', r.rows[0][8] === '취식' && doc.getSheetByName('두왕점 폐기목록').data[1][12] === '취식' && items.data[1][12] === '', [r.rows[0], items.data[1]]);
let rE = exec("api('25377', 'getMonth', ['" + mon + "', '" + vE.version + "'])");
ok('E 둘리 version moved with the 두왕 tag; 두왕 취식 in others', rE && rE.others[0].eat.rows.length === 1 && JSON.stringify(rE.others[0].eat.rows[0]) === JSON.stringify(['김성휘', 0, 0, 1, 3000, 0, 0, 4500]) && rE.others[0].eat.todo[0] === 0, rE && rE.others[0].eat);
exec("api('31949', 'addMember', ['박두왕2'])");
ok('E 두왕 member change still keeps 둘리 version', exec("api('25377', 'getMonth', ['" + mon + "', '" + rE.version + "'])") === null);

// a sheet deleted by hand comes back
M.sheets.splice(M.sheets.findIndex(x => x.name === '두왕점 월별 합계'), 1);
M.sheets.splice(M.sheets.findIndex(x => x.name === '두왕점 출근일지'), 1);
r = exec("api('31949', 'getMonth', ['" + mon + "', '', true])");
ok('E deleted sheet remade', !!doc.getSheetByName('두왕점 출근일지') && !!doc.getSheetByName('두왕점 월별 합계') && r.shifts.length === 0, sheets.map(s => s.name));
exec("api('31949', 'saveShift', ['', '" + day(1) + "', '김성휘', '09:00', '15:00', '', '" + mon + "', ''])");

// ----- Q3. a 퇴근 filled in by the page from the usual one is a normal 퇴근: the next worker's earlier 출근 trims it (교대 맞춤) -----
{
  exec("api('31949', 'saveShift', ['', '" + day(9) + "', '김성휘', '14:00', '22:00', '', '" + mon + "', ''])");
  const res = JSON.parse(JSON.stringify(exec("api('31949', 'saveShift', ['', '" + day(9) + "', '박두왕', '21:30', '23:30', '', '" + mon + "', ''])")));
  const sh = res.shifts.filter(x => x[2] === day(9));
  const mine = sh.find(x => x[3] === '김성휘');
  ok('Q3 a 14:00 – 22:00 row is trimmed to the next worker\'s 21:30 출근', mine && mine[5] === '21:30' && /교대 맞춤/.test(mine[6]), [res, sh]);
}

// ----- Q4. usualEndFor (the page): the 퇴근 filled for a 출근 that is not in the worker's table -----
{
  const page = require('fs').readFileSync(require('path').join(__dirname, '../apps-script/Index.html'), 'utf8');
  const fn = (from, to) => page.slice(page.indexOf('  function ' + from + '('), page.indexOf('  function ' + to + '('));
  const end = new Function('S', 'var HANDOVER_MIN = 60;' + /function toMin\(.*/.exec(page)[0] + /function hm\(.*/.exec(page)[0] + fn('usualEndFor', 'edAutoEnd') + 'return usualEndFor;')(
    { usualEnd: { 밤: { '00:00': '08:00' }, 저녁: { '23:30': '07:30', '14:00': '22:00' }, '*': { '09:00': '18:00' } } });
  ok('Q4 exact, within the hour (same length), past it', end('저녁', '14:00') === '22:00' && end('저녁', '14:30') === '22:30' && end('저녁', '16:00') === null);
  ok('Q4 across midnight, both ways', end('밤', '23:30') === '07:30' && end('밤', '23:00') === '07:00' && end('밤', '22:30') === null && end('저녁', '00:00') === '08:00');
  ok("Q4 no history of their own: blank", end('새직원', '09:00') === null);
}

// ----- Q5. hoursByPerson (the page): 근무 시간 of every store per person, under 지금 점포 (mine) and 모든 점포 -----
{
  const page = require('fs').readFileSync(require('path').join(__dirname, '../apps-script/Index.html'), 'utf8');
  const fn = (from, to) => page.slice(page.indexOf('  function ' + from + '('), page.indexOf('  function ' + to + '('));
  const hoursByPerson = new Function(/function toMin\(.*/.exec(page)[0] + /function addDays\(.*/.exec(page)[0] + fn('shiftDays', 'hm') + 'return hoursByPerson;')();
  const all = [];
  for (let d = 1; d <= 11; d++) all.push(['2026-12-' + String(d).padStart(2, '0'), '박경현', '09:00', '16:00', '둘리점']);   // 11 × 7 h = 77 h
  all.push(['2026-12-12', '박경현', '09:00', '16:00', '두왕점']);                                                                // 7 h
  all.push(['2026-12-13', '박경현', '09:00', null, '두왕점']);                                                                    // no 퇴근: only counted
  all.push(['2026-12-02', '두왕만', '09:00', '13:00', '두왕점']);                                                                  // 4 h, 두왕점 only
  all.push(['2026-12-03', '둘리만', '09:00', '12:00', '둘리점']);                                                                  // 3 h, 둘리점 only
  all.push(['2026-12-04', '열린만', '09:00', null, '둘리점']);                                                                     // 출근 only, no 퇴근: not listed (no hours), only counted
  all.push(['2026-11-30', '지난달', '09:00', '12:00', '둘리점']);                                                                  // last month: never
  const m = hoursByPerson(all, '2026-12', '', '둘리점', true), a = hoursByPerson(all, '2026-12', '', '둘리점', false), w = hoursByPerson(all, '2026-12', '', '두왕점', true);
  ok('Q5 박경현 = 84 h (둘리점 77 h + 두왕점 7 h) under 지금 점포 and 모든 점포', [m, a].every(r => r.hb['박경현'].m === 5040 && r.hb['박경현'].by['둘리점'] === 4620 && r.hb['박경현'].by['두왕점'] === 420), [m, a]);
  ok('Q5 a 두왕점-only person: absent under 지금 점포 둘리점, present under 모든 점포 and under 지금 점포 두왕점', !m.hb['두왕만'] && a.hb['두왕만'].m === 240 && w.hb['두왕만'].m === 240, [m, a, w]);
  ok('Q5 a 둘리점-only person has one store; last month is out', Object.keys(m.hb['둘리만'].by).join() === '둘리점' && !m.hb['지난달'] && !a.hb['지난달']);
  ok('Q5 합계 = shown people only (지금 점포 둘리점 5040 + 180, 모든 점포 + 240)', m.totM === 5040 + 180 && a.totM === 5040 + 180 + 240 && m.away && a.away, [m.totM, a.totM]);
  ok('Q5 박경현 under 두왕점 as current store: also 84 h; 둘리만 absent there', w.hb['박경현'].m === 5040 && !w.hb['둘리만']);
  ok('Q5 no 퇴근 anywhere: not listed, only counted', m.openN === 2 && !m.hb['열린만'] && a.openN === 2);
}

// ----- Q6. 인수인계 tab (the page): a read that brings the same list changes nothing on screen -----
{
  const page = require('fs').readFileSync(require('path').join(__dirname, '../apps-script/Index.html'), 'utf8');
  const line = (name) => new RegExp('^  function ' + name + '\\(.*$', 'm').exec(page)[0] + '\n';
  const HO = {}, BUSY = {}, { hoSig, hoTail } = new Function('HO', 'HO_BUSY', line('hoSig') + line('hoTail') + 'return { hoSig, hoTail };')(HO, BUSY);
  const a = { list: [{ d: '2026-12-14', t: '07:06', pos: '01', no: '5888', diff: 0, by: '' }], todo: 1, at: '09:00' };
  const same = JSON.parse(JSON.stringify(a)); same.at = '09:02';   // only the answer's time moved
  const marked = JSON.parse(JSON.stringify(a)); marked.list[0].by = '김성휘'; marked.todo = 0;
  const added = JSON.parse(JSON.stringify(a)); added.list.push({ d: '2026-12-14', t: '21:10', pos: '01', no: '6001', diff: 0, by: '' });
  ok('Q6 same receipts, only the time differs: same answer (no redraw)', hoSig(a) === hoSig(same));
  ok('Q6 a receipt marked / a new receipt / an error: another answer (redraw)', hoSig(a) !== hoSig(marked) && hoSig(a) !== hoSig(added) && hoSig(a) !== hoSig(Object.assign({}, a, { err: 'x' })));
  HO['2026-12'] = a;
  const idle = hoTail('2026-12'); BUSY['2026-12'] = 1;
  ok('Q6 note line tail: the answer time, 새로 읽는 중… while a read is on its way', idle === ' · 09:00 기준' && hoTail('2026-12') === ' · 새로 읽는 중…', [idle, hoTail('2026-12')]);
  // placeholders: nothing read yet, or this month's answer older than HO_SHOW_MS with a read on its way (never an old list drawn and swapped)
  const AT = {}, ERR = {}, B2 = {}, H2 = {}, NEWREF = {};
  const { hoSkelOn, hoMarkNew } = new Function('HO', 'HO_AT', 'HO_ERR', 'HO_BUSY', 'HO_SHOW_MS', 'curMonth', 'document', 'HO_NEW_REF',
    line('hoSkelOn') + 'var HO_NEW = {}; ' + 'function hoMarkNew(m, prev, res) { ' + /function hoMarkNew\(m, prev, res\) \{([\s\S]*?)\n  \}\n/.exec(page)[1].replace('HO_NEW = {}; HO_NEW[m] = nw;', 'HO_NEW = {}; HO_NEW[m] = nw; HO_NEW_REF.v = nw;') + '\n}' + 'return { hoSkelOn, hoMarkNew };')(H2, AT, ERR, B2, 300000, () => '2026-12', { querySelectorAll: () => [] }, NEWREF);
  ok('Q6 nothing read yet: placeholders', !!hoSkelOn('2026-12'));
  H2['2026-12'] = a; AT['2026-12'] = Date.now() - 60000;
  ok('Q6 a list under 5 min old is drawn, even while it is read again', !hoSkelOn('2026-12') && (B2['2026-12'] = 1) && !hoSkelOn('2026-12'));
  AT['2026-12'] = Date.now() - 6 * 60000;
  ok('Q6 over 5 min old: placeholders while the read runs, the old list again once it failed / is idle', !!hoSkelOn('2026-12') && (B2['2026-12'] = 0) === 0 && !hoSkelOn('2026-12') && (B2['2026-12'] = 1) && (ERR['2026-12'] = 'x') && !hoSkelOn('2026-12'));
  hoMarkNew('2026-12', a, added);
  const resume = /document\.addEventListener\("visibilitychange", function \(\) \{\s*if \(document\.hidden\) \{ hiddenAt[\s\S]*?\n  \}\);/.exec(page);
  ok('Q6 coming back to the page reads the 인수인계 list at once and shows placeholders when it is over 5 min old', !!resume && /hoPoll\(\);/.test(resume[0]) && /hoSkelOn\(curMonth\(\)\)\) render\(\)/.test(resume[0]));
  ok('Q6 only receipts that were not on screen are highlighted', Object.keys(NEWREF.v || {}).join() === '2026-12-14|01|6001', NEWREF);
}

// ----- F. JSON API (the app) -----
let out =JSON.parse(exec("doPost({ postData: { contents: JSON.stringify({ fn: 'getMonth', args: ['" + mon + "', ''], store: '31949' }) } })").text);
ok('F doPost with store', out.ok && out.r.store === '31949' && out.r.rows.length === 1, out);
out = JSON.parse(exec("doPost({ postData: { contents: JSON.stringify({ fn: 'getMonth', args: ['" + mon + "', ''] }) } })").text);
ok('F doPost without store = first store', out.ok && out.r.store === '25377', out);
out = JSON.parse(exec("doPost({ postData: { contents: JSON.stringify({ fn: 'getMonth', args: ['" + mon + "', ''], store: 'x' }) } })").text);
ok('F doPost bad store', !out.ok && /없는 점포/.test(out.err), out);

// ----- G. BGF import per store -----
BGF.pw = { '25377': 'pw-a', '31949': 'pw-b' };
BGF.jumpo = {
  '25377': { STORE_CD: '25377', STORE_NM: '울산둘리점', USER_NO: '25377' },
  '31949': { STORE_CD: '31949', PRE_STORE_CD: '170001', STORE_NM: '울산두왕점', SLC_CD: '', LOC_CD: '02', ADM_SECT_CD: '31140', STORE_OWNER_NM: '홍길동', STORE_POS_QTY: '1', STORE_IP: '10.1.2.3', SV_EMP_NO: '777', SSTORE_ID: '', RCV_ID: '1', FC_CD: 'P2', USER_GRP_ID: '0001', USER_NO: '31949', SGGD_CD: '31140999', LOGIN_USER_NO: '31949' }
};
function slip(no, id, k, lines) { return { CHIT_ID: id, head: { CHIT_NO: no, CHIT_ID: id, CHIT_FLAG: '', CHIT_YMD: ymd(k), ITEM_CNT: String(lines.length), CRE_YMDHMS: ymd(k) + '093000' }, lines: lines.map((nm, i) => ({ CHIT_NO: no, CHIT_SEQ: String(i + 1), ITEM_CD: 'i' + i, ITEM_NM: nm, LARGE_NM: '간편식', QTY: '1', WONGA_PRICE: '700.4', WONGA_AMT: '700.4', MAEGA_PRICE: '1100', MAEGA_AMT: '1100' })) }; }
BGF.slips = { '25377': [slip('A100', '04', 0, ['둘리 김밥', '둘리 우유'])], '31949': [slip('B200', '04', 0, ['두왕 김밥']), slip('B201', '24', 0, ['두왕 저회전 과자'])] };
// the 두왕 page asks before its password exists: nothing is fetched
log.fetch.length = 0;
r = exec("api('31949', 'refreshNow', [])");
ok('G no password → no BGF call', r.wait === 'pw' && log.fetch.length === 0, r);
// the owner enters it in the menu (fake ui)
S.__ui = { ButtonSet: { OK_CANCEL: 1 }, Button: { OK: 'ok' }, alerts: [], prompt: () => ({ getSelectedButton: () => 'ok', getResponseText: () => 'pw-b' }), alert(t) { this.alerts.push(t); } };
exec("menuSetPasswordFor_(__ui, STORES[1])");
ok('G menu password saved + login checked', props.BGF_PW_31949 === 'pw-b' && /로그인 확인 완료 \(울산두왕점\)/.test(S.__ui.alerts[0] || ''), S.__ui.alerts);
const ss = JSON.parse(props.BGF_SS_31949 || '{}');
ok('G SS_* taken from the login answer', ss.SS_PRE_STORE_CD === '170001' && ss.SS_STORE_NM === Buffer.from('울산두왕점').toString('base64') && ss.SS_STORE_OWNER_NM === Buffer.from('홍길동').toString('base64') && ss.SS_SGGD_CD === '31140999' && ss.SS_SV_EMP_NO === '777', ss);
ok('G first store password untouched', props.BGF_PW === 'pw-a');
// two trigger ticks: one store each
log.fetch.length = 0;
exec("liveTick({ triggerUid: 'id-liveTick' })");
exec("liveTick({ triggerUid: 'id-liveTick' })");
const dw = doc.getSheetByName('두왕점 폐기목록').data, dl = items.data;
ok('G 두왕 lines in 두왕 sheet', dw.some(x => x[3] === '두왕 김밥') && dw.some(x => x[3] === '두왕 저회전 과자' && x[18] === '저회전') && !dw.some(x => /둘리/.test(x[3])), dw.map(x => x[3]));
ok('G 둘리 lines in 둘리 sheet', dl.some(x => x[3] === '둘리 김밥') && dl.some(x => x[3] === '둘리 우유') && !dl.some(x => /두왕/.test(x[3])), dl.map(x => x[3]));
ok('G 원가 rounded', dw.find(x => x[3] === '두왕 김밥')[8] === 700);
const reqDw = log.fetch.filter(f => f.u === '/stgj020/search' && f.ds.dsSearch[0].strStoreCd === '31949');
ok('G 두왕 calls carry its own SS_*', reqDw.length >= 2 && reqDw.every(f => f.vars.SS_STORE_CD === '31949' && f.vars.SS_PRE_STORE_CD === '170001' && f.vars.SS_USER_NO === '31949' && /SS_SGGD_CD=31140999/.test(f.cookie)), reqDw.map(f => f.vars));
const reqDl = log.fetch.filter(f => f.u === '/stgj020/search' && f.ds.dsSearch[0].strStoreCd === '25377');
ok('G 둘리 calls keep the old SS_*', reqDl.length >= 2 && reqDl.every(f => f.vars.SS_PRE_STORE_CD === '160081' && f.vars.SS_SGGD_CD === '31140540' && f.vars.SS_STORE_NM === '7Jq47IKw65GY66as7KCQ'), reqDl.map(f => f.vars));
ok('G log lines marked by store', lg.data.some(x => /^\[두왕점\] /.test(x[1])) && lg.data.some(x => /실시간/.test(x[1]) && !/^\[/.test(x[1])), lg.data.map(x => x[1]));
ok('G per-store live state', props.LIVE_OK_AT && props.LIVE_OK_AT_31949 && props.LIVE_AT_31949, Object.keys(props));
r = exec("api('31949', 'refreshNow', [])");
ok('G 두왕 label after import', r.label && r.wait === '' && r.error === false, r);
// a third tick within 50 s: gated, kept session, nothing new
const logins = BGF.loginCount; log.fetch.length = 0;
exec("liveTick({ triggerUid: 'id-liveTick' })");
ok('G gate holds within 50 s', log.fetch.length === 0 && BGF.loginCount === logins, log.fetch.length);
// kept session is reused after the gate opens
props.LIVE_AT_31949 = '0'; props.LIVE_AT = String(Date.now());
exec("liveTick({ triggerUid: 'id-liveTick' })");
ok('G kept 두왕 login reused', BGF.loginCount === logins && log.fetch.length > 0 && log.fetch.every(f => /sess31949/.test(f.cookie)), [BGF.loginCount, logins]);

// ----- H. nightly: every store that can import; a failing store doesn't stop the other -----
BGF.slips['31949'].push(slip('B300', '04', 1, ['두왕 어제 빵']));
BGF.slips['25377'].push(slip('A300', '04', 1, ['둘리 어제 빵']));
out = exec("nightly({ triggerUid: 'id-nightly' })");
ok('H nightly both stores', /CU 울산둘리점/.test(out) && /CU 울산두왕점/.test(out) && dw.some(x => x[3] === '두왕 어제 빵') && dl.some(x => x[3] === '둘리 어제 빵'), out);
BGF.pw['31949'] = 'changed';
delete cache['bgf_session|31949'];
BGF.slips['25377'].push(slip('A301', '04', 1, ['둘리 어제 떡']));
threw = ''; try { exec("nightly({ triggerUid: 'id-nightly' })"); } catch (e) { threw = e.message; }
ok('H one store failing: the other still imports, error reported', /두왕점 실패/.test(threw) && dl.some(x => x[3] === '둘리 어제 떡') && log.mail.some(m => /울산두왕점/.test(m)), [threw, log.mail]);
threw = ''; try { exec("nightly({})"); } catch (e) { threw = e.message; }
ok('H nightly refuses web callers', /관리자/.test(threw), threw);

// ----- J. 월별 마감: a past month's totals are written once and don't move afterwards -----
const old = (k, name, code, qty, w, type, member, src) => [k, '2020-01-31', '2020-01-31 10:00:00', name, code, '간편식', qty, w, w * qty, 1000, 1000, k, type, type === '폐기' ? member.slice(1) : member, type ? member : '', '', '2020-01', '', src || ''];
items.data.push(old('OLD-1', '김밥', 'o1', 2, 500, '취식', '김성휘'), old('OLD-2', '우유', 'o2', 1, 700, '폐기', '전병훈'), old('OLD-3', '빵', 'o3', 1, 300, '', ''), old('OLD-4', '과자', 'o4', 1, 200, '', '', '저회전'));
delete props.CLOSED;
exec('closeAll_()');
const cl = doc.getSheetByName('월별 마감');
ok('J closed sheet made, old month written, this month not', cl && cl.data[0][0] === '월' && cl.data.some(x => x[0] === '2020-01') && !cl.data.some(x => x[0] === mon), cl && cl.data);
ok('J CLOSED property = the due month', props.CLOSED === exec('closeTarget_()') && props.CLOSED < day(0).slice(0, 7), props.CLOSED);
let jm = exec("api('25377', 'getMonth', ['2020-01', '', true])");
ok('J getMonth sends the closed totals', jm.closed && jm.closed.rows.some(c => c[0] === '김성휘' && c[3] === 2 && c[4] === 1000) && jm.closed.rows.some(c => c[0] === '전병훈' && c[1] === 1 && c[2] === 700) && jm.closed.todo[0] === 1 && jm.closed.todo[1] === 300 && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(jm.closed.at), jm.closed);
ok('J open month has no closed totals', exec("api('25377', 'getMonth', ['" + mon + "', '', true])").closed === null);
// next month a cancel slip takes back 김밥: the lines change, the closed totals don't
items.data.push(['NEW-1', '2020-02-01', '2020-02-01 09:00:00', '김밥', 'o1', '간편식', -2, -500, -1000, -1000, -1000, 'NEW', '', '', '', '', '2020-02', '', '']);
exec('closeAll_()');
jm = exec("api('25377', 'getMonth', ['2020-01', '', true])");
ok('J canceled line gone from the list, closed totals kept', !jm.rows.some(r => r[1] === 'OLD-1') && jm.closed.rows.some(c => c[0] === '김성휘' && c[4] === 1000), [jm.rows.map(r => r[1]), jm.closed]);
ok('J 2020-02 not closed again by itself (CLOSED is past it)', !cl.data.some(x => x[0] === '2020-02'));
// the owner redoes January from the menu helper: now from today's lines
out = exec("inStore_(STORES[0], function () { return closeMonth_('2020-01'); })");
jm = exec("api('25377', 'getMonth', ['2020-01', '', true])");
ok('J redo rewrites only that month', /2020-01 마감/.test(out) && !jm.closed.rows.some(c => c[0] === '김성휘') && jm.closed.rows.some(c => c[0] === '전병훈') && cl.data.filter(x => x[0] === '2020-01').length === 2, [out, cl.data]);
ok('J other store has its own state', props.CLOSED_31949 === props.CLOSED && !doc.getSheetByName('두왕점 월별 마감'));
// a late tag on a closed month moves the closed numbers too (취식 tab and 월별 합계 agree; owner, 2026-12-02: 이국환)
const rowOf = k => items.data.findIndex(x => x[0] === k) + 1;
const jc = () => exec("api('25377', 'getMonth', ['2020-01', '', true])").closed;
const pp = (c, name) => (c.rows.find(x => x[0] === name) || null);
r = exec(`api('25377', 'setTag', [${rowOf('OLD-3')}, 'OLD-3', '취식', '김성휘', '2020-01', '', '김성휘', ''])`);
let jcc = jc();
ok('J late 취식 tag: person row added, 미등록 down', JSON.stringify(pp(jcc, '김성휘')) === JSON.stringify(['김성휘', 0, 0, 1, 300, 0, 0, 1000]) && jcc.todo[0] === 0 && jcc.todo[1] === 0 && JSON.stringify(pp(jcc, '전병훈')) === JSON.stringify(['전병훈', 1, 700, 0, 0, 0, 0, 0]) && r.closed && pp(r.closed, '김성휘'), jcc);
exec(`api('25377', 'setTag', [${rowOf('OLD-4')}, 'OLD-4', '취식', '김성휘', '2020-01', '', '김성휘', ''])`);
jcc = jc();
ok('J late 저회전 tag: no 미등록 change', JSON.stringify(pp(jcc, '김성휘')) === JSON.stringify(['김성휘', 0, 0, 2, 500, 0, 0, 2000]) && jcc.todo[0] === 0, jcc);
exec(`api('25377', 'setTag', [${rowOf('OLD-3')}, 'OLD-3', '', '', '2020-01', '', '김성휘', ''])`);
exec(`api('25377', 'setTag', [${rowOf('OLD-4')}, 'OLD-4', '', '', '2020-01', '', '김성휘', ''])`);
jcc = jc();
ok('J clearing late tags: zero row removed, 미등록 back', !pp(jcc, '김성휘') && jcc.todo[0] === 1 && jcc.todo[1] === 300 && cl.data.filter(x => x[0] === '2020-01').length === 2, cl.data);
exec(`api('25377', 'setTag', [${rowOf('OLD-2')}, 'OLD-2', '', '', '2020-01', '', '전병훈', ''])`);
jcc = jc();
ok('J own 폐기 cleared late: moves to 미등록', !pp(jcc, '전병훈') && jcc.todo[0] === 2 && jcc.todo[1] === 1000, jcc);
exec(`api('25377', 'setTag', [${rowOf('OLD-2')}, 'OLD-2', '폐기', '전병훈', '2020-01', '', '전병훈', ''])`);
ok('J open month tag leaves 월별 마감 alone', (() => { const before = JSON.stringify(cl.data); exec(`api('25377', 'setTag', [2, '900-1', '취식', '김성휘', '${mon}', '', '김성휘', ''])`); const same = JSON.stringify(cl.data) === before; exec(`api('25377', 'setTag', [2, '900-1', '', '', '${mon}', '', '김성휘', ''])`); return same; })());
// one-time redo of CLOSE_REDO per store: rewrites that month once from the lines, then never again
const redo = exec('CLOSE_REDO');
cl.data.push([redo, '가짜', 9, 9, 9, 9, '2000-01-01 00:00']);
delete props.CLOSE_REDONE;
exec('closeAll_()');
ok('J CLOSE_REDO rewritten once', props.CLOSE_REDONE === redo && !cl.data.some(x => x[1] === '가짜') && cl.data.some(x => x[0] === redo && x[1] === '(미등록)'), cl.data);
cl.data.push([redo, '손으로', 1, 1, 1, 1, '2000-01-01 00:00']);
exec('closeAll_()');
ok('J CLOSE_REDO not redone on the next tick', cl.data.some(x => x[1] === '손으로'));
cl.data = cl.data.filter(x => x[0] !== redo);

// ----- I. each full name has one password across its store rosters -----
const staffApi = (store, fn, args) => exec(`api(${JSON.stringify(store)}, ${JSON.stringify(fn)}, ${JSON.stringify(args)})`);
const denied = (fn, pattern) => { try { fn(); } catch (e) { return pattern.test(e.message); } return false; };
const bMem = doc.getSheetByName('두왕점 직원');
const sharedName = '김성휘', aStore = '25377', bStore = '31949';
const legacyHash = exec("pwHash_('김성휘', 'abcd')");
bMem.data[1][3] = legacyHash;
const legacyToken = exec("token_('김성휘', " + JSON.stringify(legacyHash) + ")");
boot = staffApi(aStore, 'getBoot', [sharedName, legacyToken]);
ok('I password from old 두왕 row protects 둘리 and preserves its token',
  boot.init.meOk && boot.init.members.find(m => m.full === sharedName).hasPw);
ok('I a password is required in both stores', [aStore, bStore].every(store =>
  !staffApi(store, 'getInit', [sharedName, '']).meOk &&
  denied(() => staffApi(store, 'saveShift', ['', day(2), sharedName, '09:00', '15:00', '', mon, '']), /\[비밀번호\]/)));
ok('I a store with a blank cell cannot overwrite the existing password',
  denied(() => staffApi(aStore, 'setPassword', [sharedName, '', 'test-change']), /\[비밀번호\]/));
ok('I the same password works in both stores', [aStore, bStore].every(store =>
  staffApi(store, 'login', [sharedName, 'abcd']).token === legacyToken));
ok('I unlocking a name does not add it to another store',
  denied(() => staffApi(aStore, 'login', ['박두왕', 'abcd']), /직원 목록에 없는/));

// If old store passwords disagree, apply the same precedence regardless of the requested store.
mem.data[1][3] = exec("pwHash_('김성휘', 'other-test')");
const primaryToken = staffApi(aStore, 'login', [sharedName, 'other-test']).token;
ok('I conflicting hashes use the first configured password in both stores',
  staffApi(bStore, 'login', [sharedName, 'other-test']).token === primaryToken &&
  !staffApi(bStore, 'getInit', [sharedName, legacyToken]).meOk);

const prePasswordVersion = staffApi(aStore, 'getMonth', [mon, '']).version;
r = staffApi(bStore, 'setPassword', [sharedName, primaryToken, 'changed-test']);
const sharedToken = r.token;
ok('I changing the password in 두왕 stores the same hash in both rosters',
  !!sharedToken && sharedToken !== primaryToken && mem.data[1][3] === bMem.data[1][3] && mem.data[1][3] !== 'changed-test');
ok('I changing the password refreshes 둘리 and invalidates the old token in both stores',
  !!staffApi(aStore, 'getMonth', [mon, prePasswordVersion]) &&
  [aStore, bStore].every(store => !staffApi(store, 'getInit', [sharedName, primaryToken]).meOk));
r = staffApi(aStore, 'saveShift', ['', day(2), sharedName, '09:00', '10:00', '', mon, sharedToken]);
ok('I token returned in 두왕 actually saves a shift in 둘리', r.shifts.some(row => row[2] === day(2) && row[3] === sharedName));
for (let i = 0; i < 5; i++) denied(() => staffApi(i % 2 ? aStore : bStore, 'login', [sharedName, 'wrong-test']), /비밀번호/);
ok('I failed password attempts are counted together across stores',
  denied(() => staffApi(aStore, 'login', [sharedName, 'changed-test']), /10분 뒤/));
const getBRange = bMem.getRange;
bMem.getRange = function (row, column, ...rest) {
  if (row === 2 && column === 4) throw new Error('failed to write the second roster');
  return getBRange.call(this, row, column, ...rest);
};
try {
  ok('I an interrupted removal leaves both stores password-protected',
    denied(() => staffApi(aStore, 'setPassword', [sharedName, sharedToken, '']), /failed to write/) &&
    [aStore, bStore].every(store => !staffApi(store, 'getInit', [sharedName, '']).meOk));
} finally {
  bMem.getRange = getBRange;
}
staffApi(aStore, 'setPassword', [sharedName, sharedToken, '']);
ok('I removing a password clears both stores', mem.data[1][3] === '' && bMem.data[1][3] === '' &&
  [aStore, bStore].every(store => staffApi(store, 'getInit', [sharedName, '']).meOk));

const otherToken = staffApi(bStore, 'setPassword', ['박두왕', '', 'new-test']).token;
const newRoster = staffApi(aStore, 'addMember', ['박두왕']);
ok('I a newly added roster entry inherits the existing password', newRoster.find(m => m.full === '박두왕').hasPw &&
  staffApi(aStore, 'getInit', ['박두왕', otherToken]).meOk && !staffApi(aStore, 'getInit', ['박두왕', '']).meOk);
exec("withLock_(function () { writeMemberPassword_('박두왕', ''); })");
ok('I the manager reset also clears both stores', [aStore, bStore].every(store => staffApi(store, 'getInit', ['박두왕', '']).meOk));

// ----- K. backups: nightly copies every sheet into its own file; the menu helper brings them back -----
const kst = fmt(new Date(), 'KST', 'yyyy-MM-dd'), dSlot = 'D' + new Date(kst + 'T00:00:00Z').getUTCDay();
const bakOf = slot => M.docs.find(d => d.getId() === props['BAK_' + slot]);
let bk = bakOf(dSlot);
const plain = n => !/월별 합계$/.test(n);
ok('K nightly made today\'s weekday backup', bk && props['BAK_AT_' + dSlot] && bk.getName() === '직원 취식 목록 백업 · ' + '일월화수목금토'[+dSlot.slice(1)] + '요일', Object.keys(props).filter(k => /^BAK/.test(k)));
exec("backupTo_('" + dSlot + "')");   // again: 월별 마감 was made (J) after the nightly backup (H)
ok('K backup = every sheet but 월별 합계, + 백업 정보, no "Copy of"',
  JSON.stringify(bk.sheets.map(x => x.name).filter(n => n !== '백업 정보').sort()) === JSON.stringify(sheets.map(x => x.name).filter(plain).sort()) && bk.sheets[0].name === '백업 정보' && !bk.sheets.some(x => /Copy of|Sheet1/.test(x.name)), bk.sheets.map(x => x.name));
ok('K same slot again: replaced, not doubled', bakOf(dSlot) === bk && bk.sheets.length === sheets.filter(x => plain(x.name)).length + 1, bk.sheets.map(x => x.name));
// rows as the sheet shows them (a restore copies the whole grid, so the mock pads with empty cells)
const snap = x => JSON.stringify(x.data.slice(0, x.getLastRow()).map(r => { r = r.slice(); while (r.length && (r[r.length - 1] === '' || r[r.length - 1] === undefined)) r.pop(); return r; }));
const goodShifts = snap(sh), goodMem = snap(mem), nDocs = M.docs.length;
// someone ruins the data: 출근일지 emptied, 직원 sheet deleted, 폐기 tags wiped
sh.data.length = 1;
M.sheets.splice(M.sheets.indexOf(mem), 1);
const goodTags = snap(items);
items.data.forEach((x, i) => { if (i) x[12] = x[13] = x[14] = x[15] = ''; });
const vBefore = props.VER;
let back = exec("restoreFrom_('" + dSlot + "', null)");
ok('K restore brings back every sheet', back.length === bk.sheets.length - 1 && snap(doc.getSheetByName('출근일지')) === goodShifts && snap(doc.getSheetByName('직원')) === goodMem && snap(items) === goodTags && goodTags.indexOf('취식') > 0, back);
ok('K live sheet object kept, nothing left over', doc.getSheetByName('출근일지') === sh && !sheets.some(x => /Copy of/.test(x.name)) && sheets.filter(x => x.name === '직원').length === 1, sheets.map(x => x.name));
ok('K versions moved so pages reload', props.VER !== vBefore && props.SVER && props.VER_31949, [vBefore, props.VER]);
const rb = bakOf('R');
ok('K the ruined state went to 되살리기 직전 first', rb && rb.getSheetByName('출근일지').data.length === 1 && !rb.getSheetByName('직원') && M.docs.length === nDocs + 1, rb && rb.sheets.map(x => x.name));
// only some sheets
sh.data.length = 1; const m2 = doc.getSheetByName('직원'), memRows = m2.getLastRow(); m2.getRange(memRows + 1, 1, 1, 4).setValues([['새사람', '사람', '', '']]);
back = exec("restoreFrom_('" + dSlot + "', ['출근일지'])");
ok('K restore only the named sheet', back.length === 1 && snap(sh) === goodShifts && m2.getLastRow() === memRows + 1, back);
ok('K list newest first, has R', (() => { const l = exec('backupList_()'); return l.length >= 2 && l[0].when >= l[l.length - 1].when && l.some(b => b.slot === 'R'); })());
// a backup file deleted by hand: the next backup makes a new one
bk.gone = true;
exec("backupTo_('" + dSlot + "')");
ok('K deleted backup file is made again', bakOf(dSlot) && bakOf(dSlot) !== bk && bakOf(dSlot).getSheetByName('출근일지'));
threw = ''; try { exec("restoreFrom_('M7', null)"); } catch (e) { threw = e.message; }
ok('K missing slot refused', /찾지 못했어요/.test(threw), threw);
threw = ''; try { exec("api('25377', 'restoreFrom_', ['" + dSlot + "', null])"); } catch (e) { threw = e.message; }
ok('K not callable through api()', /알 수 없는/.test(threw), threw);
threw = ''; try { exec('menuRestore()'); } catch (e) { threw = e.message; }
ok('K menu needs the spreadsheet ui', /no ui/.test(threw), threw);

// ----- L. Google account access (the check is on from here) -----
delete props.ACCESS_OFF;
const post = (body) => JSON.parse(exec('doPost({ postData: { contents: ' + JSON.stringify(JSON.stringify(body)) + ' } })').text);
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377' });
ok('L no key: data refused', out.ok === false && /^\[접근\]/.test(out.err), out);
threw = ''; try { exec("api('25377', 'getBoot', ['', ''])"); } catch (e) { threw = e.message; }
ok('L no key: api() refused', /^\[접근\]/.test(threw), threw);
threw = ''; try { exec("getBoot('김성휘', '')"); } catch (e) { threw = e.message; }
ok('L direct call refused', /^\[접근\]/.test(threw), threw);
out = post({ fn: 'getPage', args: [''] });
ok('L getPage open without a key', out.ok === true && out.r && out.r.hash, out);
out = post({ fn: 'redeem', args: ['ABCDEFGH'] });
ok('L the old 접근 코드 call is gone', out.ok === false && /알 수 없는/.test(out.err), out);
const N1 = 'nonce-aaaaaaaaaaaaaaaaaaaa', N2 = 'nonce-bbbbbbbbbbbbbbbbbbbb', N3 = 'nonce-cccccccccccccccccccc';
exec("GOOGLE_CLIENT_ID = ''");
out = post({ fn: 'gLogin', args: [N1, 'aa.bb.cc'] });
ok('L no client id yet: sign-in says so', out.ok === false && /설정되지 않았/.test(out.err), out);
const CID = 'test-client.apps.googleusercontent.com';
exec("GOOGLE_CLIENT_ID = '" + CID + "'");
const exp = Math.floor(Date.now() / 1000) + 3600;
S.__tokens = {
  'h.staff.s': { aud: CID, iss: 'https://accounts.google.com', email: 'Staff@Gmail.com', email_verified: 'true', exp: String(exp) },
  'h.other.s': { aud: 'someone-else.apps.googleusercontent.com', iss: 'accounts.google.com', email: 'x@gmail.com', email_verified: 'true', exp: String(exp) },
  'h.old.s': { aud: CID, iss: 'accounts.google.com', email: 'old@gmail.com', email_verified: 'true', exp: String(Math.floor(Date.now() / 1000) - 10) },
  'h.owner.s': { aud: CID, iss: 'accounts.google.com', email: 'o@x', email_verified: 'true', exp: String(exp) },
  'h.legacy.s': { aud: CID, iss: 'accounts.google.com', email: 'legacy@gmail.com', email_verified: 'true', exp: String(exp) }
};
// tok(kind, nonce): a token whose claims are kind's, carrying that nonce (as Google puts the request's nonce in it)
const tok = (kind, n) => { const t = 'h.' + kind + n + '.s'; S.__tokens[t] = Object.assign({}, S.__tokens['h.' + kind + '.s'], { nonce: n }); return t; };
out = post({ fn: 'gPoll', args: [N1, ''] });
ok('L poll before sign-in: none', out.ok === true && out.r.s === 'none', out);
out = post({ fn: 'gLogin', args: [N1, tok('other', N1)] });
ok('L token for another app refused', out.ok === false && /확인하지 못했/.test(out.err), out);
out = post({ fn: 'gLogin', args: [N1, tok('old', N1)] });
ok('L expired token refused', out.ok === false, out);
out = post({ fn: 'gLogin', args: [N2, tok('staff', N1)] });
ok('L token made for another nonce refused', out.ok === false && /확인하지 못했/.test(out.err), out);
out = post({ fn: 'gLogin', args: [N1, 'not-a-token'] });
ok('L junk token refused', out.ok === false, out);
out = post({ fn: 'gLogin', args: ['short', tok('staff', 'short')] });
ok('L bad nonce refused', out.ok === false, out);
const mails = log.mail.length;
out = post({ fn: 'gLogin', args: [N1, tok('staff', N1)] });
ok('L new account: waits, email lower-cased', out.ok === true && out.r.s === 'wait' && out.r.email === 'staff@gmail.com', out);
ok('L owner gets one mail with the request', log.mail.length === mails + 1 && /staff@gmail\.com/.test(log.mail[log.mail.length - 1]), log.mail.slice(-1));
post({ fn: 'gLogin', args: [N2, tok('staff', N2)] });
ok('L same account again: no second mail', log.mail.length === mails + 1);
out = post({ fn: 'gPoll', args: [N1, ''] });
ok('L poll while waiting: wait, no key', out.ok === true && out.r.s === 'wait' && !out.r.dev, out);
ok('L ACCOUNTS has it waiting', JSON.parse(props.ACCOUNTS)['staff@gmail.com'].s === 'wait');
// the owner's mail link
let page = exec("doGet({ parameter: { allow: 'staff@gmail.com', s: 'wrong' } })").html;
ok('L allow link with a bad sig: no button', /맞지 않아요/.test(page) && !/allowAccount/.test(page));
const sig = exec("allowSig_('staff@gmail.com')");
page = exec("doGet({ parameter: { allow: 'staff@gmail.com', s: '" + sig + "' } })").html;
ok('L allow link: button page', /allowAccount\("staff@gmail.com"/.test(page), page.slice(0, 200));
threw = ''; try { exec("allowAccount('staff@gmail.com', 'nope')"); } catch (e) { threw = e.message; }
ok('L allowAccount needs the sig', /맞지 않아요/.test(threw), threw);
exec("allowAccount('staff@gmail.com', '" + sig + "')");
out = post({ fn: 'gPoll', args: [N1, ''] });
ok('L allowed: poll gives a device key', out.ok === true && out.r.s === 'ok' && /^g:staff@gmail\.com:[\w-]{32}$/.test(out.r.dev), out);
const dev = out.r.dev;
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: dev });
ok('L key opens data (doPost)', out.ok === true && out.r && out.r.rows, out.err);
ok('L key opens data (api)', exec("api('25377', 'getInit', ['김성휘', ''], '" + dev + "')").members.length >= 1);
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: 'g:boss@gmail.com:' + dev.slice(-32) });
ok('L key with another email refused', out.ok === false && /^\[접근\]/.test(out.err), out);
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: dev.slice(0, -32) + 'x'.repeat(32) });
ok('L forged key refused', out.ok === false && /^\[접근\]/.test(out.err), out);
threw = ''; try { exec("getBoot('김성휘', '')"); } catch (e) { threw = e.message; }
ok('L direct call still refused after a good api call', /^\[접근\]/.test(threw), threw);
out = post({ fn: 'gPoll', args: [N3, ''] });
ok('L another phone, same account: signs in, gets in (always allowed)', out.r.s === 'none' && post({ fn: 'gLogin', args: [N3, tok('staff', N3)] }).r.s === 'ok' && post({ fn: 'gPoll', args: [N3, ''] }).r.dev === dev);
// cut the account: its key stops at once; allowing again brings it back
exec("setAccount_('staff@gmail.com', 'no')");
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: dev });
ok('L cut account: key refused at once', out.ok === false && /^\[접근\]/.test(out.err), out);
ok('L cut account: poll says no', post({ fn: 'gPoll', args: [N1, ''] }).r.s === 'no');
exec("setAccount_('staff@gmail.com', 'ok')");
ok('L allowed again: same key works', post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: dev }).ok === true);
// the owner is always in
out = post({ fn: 'gLogin', args: ['nonce-owner-aaaaaaaaaaaaaaa', tok('owner', 'nonce-owner-aaaaaaaaaaaaaaa')] });
ok('L owner: ok at once', out.r.s === 'ok' && post({ fn: 'gPoll', args: ['nonce-owner-aaaaaaaaaaaaaaa', ''] }).r.s === 'ok', out);
// a phone with a key from the 접근 코드 days: its account is allowed by itself (until ACCESS_OLD_UNTIL)
exec("ACCESS_OLD_UNTIL = '2999-12-31'");   // the real date in Code.gs is over; this case is about the rule before it
const oldId = 'abcdefghijklmnop', oldDev = oldId + '.' + exec("b64_(Utilities.computeHmacSha256Signature('dev|" + oldId + "', secret_('ACCESS_KEY'))).slice(0, 32)");
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: oldDev });
ok('L old 접근 코드 key alone no longer opens data', out.ok === false && /^\[접근\]/.test(out.err), out);
post({ fn: 'gLogin', args: ['nonce-legacy-aaaaaaaaaaaaaa', tok('legacy', 'nonce-legacy-aaaaaaaaaaaaaa')] });
ok('L waiting account + a forged old key: still waits', post({ fn: 'gPoll', args: ['nonce-legacy-aaaaaaaaaaaaaa', oldId + '.' + 'y'.repeat(32)] }).r.s === 'wait');
out = post({ fn: 'gPoll', args: ['nonce-legacy-aaaaaaaaaaaaaa', oldDev] });
ok('L waiting account + a good old key: allowed by itself', out.r.s === 'ok' && /^g:legacy@gmail\.com:/.test(out.r.dev) && /접근 코드/.test(JSON.parse(props.ACCOUNTS)['legacy@gmail.com'].n), out);
exec("ACCESS_OLD_UNTIL = '2000-01-01'");
exec("setAccount_('legacy@gmail.com', 'wait')");
ok('L after ACCESS_OLD_UNTIL: an old key no longer allows', post({ fn: 'gPoll', args: ['nonce-legacy-aaaaaaaaaaaaaa', oldDev] }).r.s === 'wait');
props.ACCESS_KEY = 'rotated-key';
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: dev });
ok('L new ACCESS_KEY: every key stops (accounts stay allowed)', out.ok === false && JSON.parse(props.ACCOUNTS)['staff@gmail.com'].s === 'ok', out);
ok('L ... and signing in again gives the new key', post({ fn: 'gPoll', args: [N1, ''] }).r.dev !== dev);
for (let i = 0; i < 45; i++) exec("setAccount_('spam" + i + "@gmail.com', 'wait')");
const acc = JSON.parse(props.ACCOUNTS);
ok('L at most 40 waiting requests, allowed ones kept', Object.keys(acc).filter(k => acc[k].s === 'wait').length === 40 && acc['staff@gmail.com'].s === 'ok' && !acc['spam0@gmail.com'], Object.keys(acc).length);
// N: the page's 접근 계정 screen, only for the owner's own key
const ownDev = post({ fn: 'gPoll', args: ['nonce-owner-aaaaaaaaaaaaaaa', ''] }).r.dev, staffDev = post({ fn: 'gPoll', args: [N1, ''] }).r.dev;
ok('N keys for owner and staff', /^g:o@x:/.test(ownDev) && /^g:staff@gmail\.com:/.test(staffDev));
out = post({ fn: 'getInit', args: ['', ''], store: '25377', dev: staffDev });
ok('N staff: getInit has no admin', out.ok === true && !('admin' in out.r), out.err);
out = post({ fn: 'getAccounts', args: [], dev: staffDev });
ok('N staff: getAccounts refused', out.ok === false && /^\[관리자\]/.test(out.err), out);
out = post({ fn: 'setAccess', args: ['spam5@gmail.com', 'ok'], dev: staffDev });
ok('N staff: setAccess refused, nothing changed', out.ok === false && JSON.parse(props.ACCOUNTS)['spam5@gmail.com'].s === 'wait', out);
threw = ''; try { exec('getAccounts()'); } catch (e) { threw = e.message; }
ok('N direct call refused', /^\[접근\]/.test(threw), threw);
out = post({ fn: 'getInit', args: ['', ''], store: '25377', dev: ownDev });
ok('N owner: getInit says admin with the waiting count', out.ok === true && out.r.admin && out.r.admin.wait === 40, out.r && out.r.admin);
out = post({ fn: 'getAccounts', args: [], dev: ownDev });
ok('N owner: list, waiting first, owner kept apart', out.ok === true && out.r.owner === 'o@x' && out.r.list[0].s === 'wait' && out.r.list.every(a => a.e !== 'o@x') && out.r.list.some(a => a.e === 'staff@gmail.com' && a.s === 'ok'), out.err);
out = post({ fn: 'setAccess', args: ['spam5@gmail.com', 'ok'], dev: ownDev });
ok('N allow a waiting account: answers the new list', out.ok === true && out.r.list.find(a => a.e === 'spam5@gmail.com').s === 'ok' && JSON.parse(props.ACCOUNTS)['spam5@gmail.com'].n === '앱에서 허용', out);
out = post({ fn: 'setAccess', args: [' New@Gmail.com ', 'ok'], dev: ownDev });
ok('N allow a new email ahead of time', out.ok === true && JSON.parse(props.ACCOUNTS)['new@gmail.com'].s === 'ok' && JSON.parse(props.ACCOUNTS)['new@gmail.com'].n === '미리 허용', out);
post({ fn: 'setAccess', args: ['staff@gmail.com', 'no'], dev: ownDev });
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: staffDev });
ok('N cut from the page: that key stops at once', out.ok === false && /^\[접근\]/.test(out.err), out);
post({ fn: 'setAccess', args: ['staff@gmail.com', 'ok'], dev: ownDev });
ok('N allowed again from the page: same key works', post({ fn: 'getMonth', args: [mon, ''], store: '25377', dev: staffDev }).ok === true);
out = post({ fn: 'setAccess', args: ['spam6@gmail.com', 'del'], dev: ownDev });
ok('N 지우기 removes it from the list', out.ok === true && !JSON.parse(props.ACCOUNTS)['spam6@gmail.com'] && out.r.list.every(a => a.e !== 'spam6@gmail.com'), out);
out = post({ fn: 'setAccess', args: ['o@x', 'no'], dev: ownDev });
ok('N the owner account cannot be cut', out.ok === false && /늘 들어와요/.test(out.err), out);
out = post({ fn: 'setAccess', args: ['not-an-email', 'ok'], dev: ownDev });
ok('N a bad email is refused', out.ok === false && /이메일/.test(out.err), out);
out = post({ fn: 'setAccess', args: ['x@gmail.com', 'boss'], dev: ownDev });
ok('N an unknown state is refused', out.ok === false && !JSON.parse(props.ACCOUNTS)['x@gmail.com'], out);
// names: every save counts the name it was made with for that account; the owner can write one over it
const names = () => JSON.parse(props.ACCNAMES || '{}');
const shiftAs = (who, d, s, e) => post({ fn: 'saveShift', args: ['', day(d), who, s, e, '', mon, ''], store: '25377', dev: staffDev });
out = shiftAs('전병훈', 20, '09:00', '10:00');
ok('N a save counts its name for the account', out.ok === true && names()['staff@gmail.com'].c['전병훈'][0] === 1, [out.err, names()]);
shiftAs('전병훈', 21, '09:00', '10:00'); shiftAs('김성휘', 22, '09:00', '10:00');
out =post({ fn: 'getAccounts', args: [], dev: ownDev });
let st = out.r.list.find(a => a.e === 'staff@gmail.com');
ok('N the list shows the most-used name', st.u === '전병훈' && st.nm === '' && out.r.own.u === '' && out.r.own.nm === '', [st, out.r.own]);
shiftAs('김성휘', 24, '09:00', '10:00'); shiftAs('김성휘', 25, '09:00', '10:00');
ok('N ... and follows the counts', post({ fn: 'getAccounts', args: [], dev: ownDev }).r.list.find(a => a.e === 'staff@gmail.com').u === '김성휘', names());
out = post({ fn: 'setAccName', args: ['Staff@gmail.com', '  병훈이  '], dev: ownDev });
st = out.r && out.r.list.find(a => a.e === 'staff@gmail.com');
ok('N the owner names an account', out.ok === true && st.nm === '병훈이' && st.u === '김성휘' && names()['staff@gmail.com'].c['김성휘'][0] === 3, [out.err, st]);
out = post({ fn: 'setAccName', args: ['staff@gmail.com', ''], dev: ownDev });
st = out.r.list.find(a => a.e === 'staff@gmail.com');
ok('N an empty name goes back to the most-used one', st.nm === '' && st.u === '김성휘' && !('nm' in names()['staff@gmail.com']), st);
out = post({ fn: 'setAccName', args: ['o@x', '사장'], dev: ownDev });
ok('N the owner names their own account', out.ok === true && out.r.own.nm === '사장', out.r && out.r.own);
out = post({ fn: 'setAccName', args: ['staff@gmail.com', '가'.repeat(21)], dev: ownDev });
ok('N a name over 20 letters is refused', out.ok === false && /20자/.test(out.err), out);
out = post({ fn: 'setAccName', args: ['nobody@gmail.com', '누구'], dev: ownDev });
ok('N a name for an account not on the list is refused', out.ok === false && !names()['nobody@gmail.com'], out);
out = post({ fn: 'setAccName', args: ['staff@gmail.com', '나'], dev: staffDev });
ok('N staff: setAccName refused', out.ok === false && /^\[관리자\]/.test(out.err) && !names()['staff@gmail.com'].nm, out);
post({ fn: 'setAccName', args: ['spam5@gmail.com', '스팸'], dev: ownDev });
post({ fn: 'setAccess', args: ['spam5@gmail.com', 'del'], dev: ownDev });
ok('N 지우기 drops its name too', !names()['spam5@gmail.com'], names());
// 새 요청 자동 허용: while on, a new account gets in right after its Google sign-in
const accs = () => JSON.parse(props.ACCOUNTS);
const autoTok = (who, n) => { S.__tokens['h.' + who + '.s'] = { aud: CID, iss: 'accounts.google.com', email: who + '@gmail.com', email_verified: 'true', exp: String(exp) }; return tok(who, n); };
post({ fn: 'gLogin', args: ['nonce-wait1-aaaaaaaaaaaaaaa', autoTok('wait1', 'nonce-wait1-aaaaaaaaaaaaaaa')] });
ok('A before: a new account waits', accs()['wait1@gmail.com'].s === 'wait');
out = post({ fn: 'setAutoAllow', args: [48], dev: staffDev });
ok('A staff: setAutoAllow refused', out.ok === false && /^\[관리자\]/.test(out.err) && !props.AUTO_ALLOW, out);
out = post({ fn: 'setAutoAllow', args: [5], dev: ownDev });
ok('A an hour count not offered is refused', out.ok === false && !props.AUTO_ALLOW, out);
const t0 = Date.now();
out = post({ fn: 'setAutoAllow', args: [48], dev: ownDev });
ok('A owner turns it on for 48 h', out.ok === true && out.r.auto && out.r.auto.h === 48 && Math.abs(out.r.auto.u - (t0 + 48 * 3600000)) < 5000, out);
ok('A ... and every waiting account is allowed', Object.values(accs()).every(a => a.s !== 'wait') && accs()['wait1@gmail.com'].n === '자동 허용' && out.r.list.every(a => a.s !== 'wait'), out.r && out.r.list.slice(0, 3));
ok('A ... the 더보기 badge is 0', post({ fn: 'getInit', args: ['', ''], store: '25377', dev: ownDev }).r.admin.wait === 0);
exec("CacheService.getScriptCache().remove('glMail')");
const m0 = log.mail.length;
out = post({ fn: 'gLogin', args: ['nonce-auto1-aaaaaaaaaaaaaaa', autoTok('auto1', 'nonce-auto1-aaaaaaaaaaaaaaa')] });
ok('A new account: ok right after sign-in', out.ok === true && out.r.s === 'ok' && accs()['auto1@gmail.com'].s === 'ok' && accs()['auto1@gmail.com'].n === '자동 허용', out);
ok('A ... poll gives its key at once', /^g:auto1@gmail\.com:/.test(post({ fn: 'gPoll', args: ['nonce-auto1-aaaaaaaaaaaaaaa', ''] }).r.dev || ''));
ok('A ... the owner gets a 자동 허용 mail (no allow link)', log.mail.length === m0 + 1 && /자동 허용/.test(log.mail[m0]) && !/allow=/.test(log.mail[m0]), log.mail.slice(m0));
exec("setAccount_('auto1@gmail.com', 'no')");
out = post({ fn: 'gLogin', args: ['nonce-auto2-aaaaaaaaaaaaaaa', tok('auto1', 'nonce-auto2-aaaaaaaaaaaaaaa')] });
ok('A a cut account stays cut', out.r.s === 'no' && accs()['auto1@gmail.com'].s === 'no', out);
exec("setAccount_('auto3@gmail.com', 'wait')");
post({ fn: 'gLogin', args: ['nonce-auto3-aaaaaaaaaaaaaaa', autoTok('auto3', 'nonce-auto3-aaaaaaaaaaaaaaa')] });
ok('A a waiting account signing in again gets in', accs()['auto3@gmail.com'].s === 'ok');
exec("setAccount_('auto3@gmail.com', 'wait')");
ok('A ... and so does its poll', post({ fn: 'gPoll', args: ['nonce-auto3-aaaaaaaaaaaaaaa', ''] }).r.s === 'ok');
props.AUTO_ALLOW = JSON.stringify({ u: Date.now() - 1000, h: 48 });
out = post({ fn: 'gLogin', args: ['nonce-auto4-aaaaaaaaaaaaaaa', autoTok('auto4', 'nonce-auto4-aaaaaaaaaaaaaaa')] });
ok('A after the end: a new account waits again', out.r.s === 'wait' && post({ fn: 'getAccounts', args: [], dev: ownDev }).r.auto === null, out);
post({ fn: 'setAutoAllow', args: [24], dev: ownDev });
out = post({ fn: 'setAutoAllow', args: [0], dev: ownDev });
ok('A owner turns it off', out.ok === true && out.r.auto === null && !('AUTO_ALLOW' in props), out);
out = post({ fn: 'gLogin', args: ['nonce-auto5-aaaaaaaaaaaaaaa', autoTok('auto5', 'nonce-auto5-aaaaaaaaaaaaaaa')] });
ok('A off: a new account waits', out.r.s === 'wait', out);
props.ACCESS_OFF = '1';
const namesBefore = props.ACCNAMES;
post({ fn: 'saveShift', args: ['', day(26), '김성휘', '09:00', '10:00', '', mon, ''], store: '25377' });
ok('N a save without a key counts for nobody', props.ACCNAMES === namesBefore);
delete props.ACCESS_OFF;
props.ACCESS_OFF = '1';
out = post({ fn: 'getMonth', args: [mon, ''], store: '25377' });
ok('L ACCESS_OFF = 1 opens it (emergency switch)', out.ok === true, out.err);
out = post({ fn: 'getAccounts', args: [] });
ok('N ACCESS_OFF does not open the 접근 계정 screen without the owner key', out.ok === false && /^\[관리자\]/.test(out.err), out);
threw = ''; try { exec('menuAccounts()'); } catch (e) { threw = e.message; }
ok('L access menu needs the spreadsheet ui', /no ui/.test(threw), threw);

// ----- O. a month's shifts carry the month's edges (owner, 2026-12-02: a night counts on the day it started) -----
{
  const sf = (m, rows) => exec("shiftsFor_('" + m + "', " + JSON.stringify(rows) + ")").map(x => x[2] + ' ' + x[4]);
  const rows = [['2026-10-31', '22:00', '08:00'], ['2026-10-30', '22:00', '08:00'], ['2026-11-15', '09:00', '15:00'], ['2026-11-30', '22:00', '00:00'],
    ['2026-12-01', '00:00', '08:00'], ['2026-12-01', '07:30', '12:30'], ['2026-12-31', '22:00', '00:00'], ['2027-01-01', '00:00', '08:00'], ['2027-01-01', '08:00', '15:00']]
    .map((x, i) => ({ row: i + 2, key: 'k' + i, date: x[0], member: '이제일', start: x[1], end: x[2], memo: '' }));
  let got = sf('2026-11', rows);
  ok('O November: last day of October, the month, and 12/01 00:00 only', JSON.stringify(got) === JSON.stringify(['2026-10-31 22:00', '2026-11-15 09:00', '2026-11-30 22:00', '2026-12-01 00:00']), got);
  got = sf('2026-12', rows);
  ok('O December reaches 2027-01-01 00:00 over the year end', JSON.stringify(got) === JSON.stringify(['2026-11-30 22:00', '2026-12-01 00:00', '2026-12-01 07:30', '2026-12-31 22:00', '2027-01-01 00:00']), got);
}

// ----- P. 등급 (owner, 2026-12-02): 관리자 / 매니저 always have a password (default 0000); 직원 see only their own 취식 -----
{
  exec("GRADES = { '김성휘': '관리자', '전병훈': '매니저' }");
  Object.keys(cache).filter(k => k.startsWith('pwfail_')).forEach(k => delete cache[k]);   // section I locked 김성휘 for 10 min
  const A = '25377';
  exec("withLock_(function () { writeMemberPassword_('김성휘', ''); writeMemberPassword_('전병훈', ''); })");
  staffApi(A, 'addMember', ['이직원']);
  staffApi(A, 'addMember', ['박직원']);
  const line = (k, nm, type, who, member) => ['p-' + k, day(1), day(1) + ' 12:0' + k + ':00', nm, 'p' + k, '간편식', 1, 500, 500, 900, 900, '90' + k, type, who, member, '', mon, '', ''];
  items.data.push(line(1, '김밥P', '취식', '김성휘', '김성휘'), line(2, '우유P', '취식', '이직원', '이직원'), line(3, '빵P', '폐기', '성휘', '김성휘'), line(4, '콜라P', '취식', '박직원', '박직원'));
  let init = staffApi(A, 'getInit', ['김성휘', '']);
  const mOf = (ms, f) => ms.find(m => m.full === f);
  ok('P 관리자 without a password gets the default one', !init.meOk && mOf(init.members, '김성휘').hasPw && mOf(init.members, '김성휘').grade === '관리자' && mOf(init.members, '이직원').grade === '직원' && !mOf(init.members, '이직원').hasPw, init.members);
  ok('P no sheet write for the default password', mem.data[1][3] === '');
  const adm = staffApi(A, 'login', ['김성휘', '0000']).token, mgr = staffApi(A, 'login', ['전병훈', '0000']).token;
  ok('P 관리자 and 매니저 log in with 0000 (in every store of the name)', !!adm && !!mgr && staffApi(A, 'getInit', ['김성휘', adm]).meOk && staffApi(bStore, 'getInit', ['김성휘', adm]).meOk);
  ok('P a 관리자 cannot remove the password', denied(() => staffApi(A, 'setPassword', ['김성휘', adm, '']), /없앨 수 없어요/));
  const isEat = r => r[8] === '취식';
  const wk = staffApi(A, 'getMonth', [mon, '', true, '이직원', '']);
  ok('P 직원: own 취식 only, every 폐기 kept', wk.own === '이직원' && wk.rows.filter(isEat).every(r => r[9] === '이직원') && wk.rows.some(r => r[1] === 'p-2') && wk.rows.some(r => r[1] === 'p-3') && !wk.rows.some(r => r[1] === 'p-1' || r[1] === 'p-4'), wk.rows.map(r => [r[1], r[8], r[9]]));
  ok('P 직원: other stores send no one else\'s 취식', wk.others.every(o => o.eat.rows.every(c => c[0] === '이직원' || (!c[3] && !c[4]))), wk.others.map(o => o.eat));
  const ad = staffApi(A, 'getMonth', [mon, '', true, '김성휘', adm]), mg = staffApi(A, 'getMonth', [mon, '', true, '전병훈', mgr]);
  ok('P 관리자 / 매니저 see everyone\'s 취식', [ad, mg].every(x => x.own === undefined && ['p-1', 'p-2', 'p-4'].every(k => x.rows.some(r => r[1] === k))) && ad.others.some(o => o.eat.rows.some(c => c[0] === '김성휘' && c[4] > 0)));
  const bad = staffApi(A, 'getMonth', [mon, '', true, '김성휘', 'old-token']);
  ok('P a 관리자 name without its password sees no 취식', bad.own === '' && !bad.rows.some(isEat), bad.rows.map(r => [r[1], r[8]]));
  ok('P the version says who it is for', wk.version !== ad.version && staffApi(A, 'getMonth', [mon, wk.version, false, '이직원', '']) === null && staffApi(A, 'getMonth', [mon, wk.version, false, '김성휘', adm]) !== null && staffApi(A, 'getMonth', [mon, ad.version, false, '김성휘', adm]) === null);
  const kept = staffApi(A, 'getMonth', [mon, '', false, '김성휘', adm]);
  ok('P the kept answer stays whole after a 직원 call', ['p-1', 'p-4'].every(k => kept.rows.some(r => r[1] === k)));
  r = staffApi(A, 'setTag', [0, 'p-2', '', '이직원', mon, '', '이직원', '']);
  ok('P a 직원\'s tag answer is filtered too', r.own === '이직원' && !r.rows.some(isEat), r.rows.map(x => [x[1], x[8], x[9]]));
  const adm2 = staffApi(A, 'setPassword', ['김성휘', adm, 'new-admin-pw']).token;
  ok('P a changed 관리자 password replaces 0000', !!adm2 && denied(() => staffApi(A, 'login', ['김성휘', '0000']), /맞지 않아요/) && staffApi(A, 'getInit', ['김성휘', adm2]).meOk);
  // owner, 2026-12-02: "only for my google account, ignore other people's password"
  const accOff = props.ACCESS_OFF; delete props.ACCESS_OFF;
  out = post({ fn: 'getInit', args: ['김성휘', ''], store: A, dev: ownDev });
  const ownSave = post({ fn: 'saveShift', args: ['', day(27), '김성휘', '09:00', '10:00', '', mon, ''], store: A, dev: ownDev });
  const staffSave = post({ fn: 'saveShift', args: ['', day(27), '김성휘', '11:00', '12:00', '', mon, ''], store: A, dev: staffDev });
  ok('P the owner Google account skips staff passwords; another account does not', out.ok && out.r.meOk === true && ownSave.ok && !staffSave.ok && /\[비밀번호\]/.test(staffSave.err), [out, ownSave.err, staffSave.err]);
  if (accOff !== undefined) props.ACCESS_OFF = accOff;
  exec("GRADES = {}");
}

// ----- Q. usual shift: a night entered as two rows counts as one 22:00 – 08:00 (owner, 2026-12-03) -----
{
  const q = (k, dt, m, a, b) => ({ key: k, date: dt, member: m, start: a, end: b });
  const u = exec('usualShifts_(' + JSON.stringify([
    q('q2', day(4), '이제일', '00:00', '08:00'), q('q1', day(5), '이제일', '22:00', '00:00'),   // morning half listed first
    q('q3', day(4), '이제일', '22:00', '00:00'), q('q4', day(3), '이제일', '00:00', '08:00'),
    q('q5', day(2), '이제일', '22:00', '00:00'),   // its morning half not entered
    q('q6', day(3), '김성휘', '22:00', '08:00'), q('q7', day(3), '전병훈', '00:00', '08:00'), q('q8', day(2), '전병훈', '00:00', '08:00')]) + ')');
  ok('Q two-row nights are one shift; a lone 00:00 row stays itself', u['이제일'].join('-') === '22:00-08:00' && u['김성휘'].join('-') === '22:00-08:00' && u['전병훈'].join('-') === '00:00-08:00' && u['*'].join('-') === '22:00-08:00', u);
}

// ----- Q2. usualEnds_: the 퇴근 a worker usually has for a 출근 (owner, 2026-12-11: 퇴근 follows 출근) -----
{
  const q = (k, dt, m, a, b) => ({ key: k, date: dt, member: m, start: a, end: b });
  const e = exec('usualEnds_(' + JSON.stringify([
    q('e1', day(2), '이제일', '14:00', '22:00'), q('e2', day(3), '이제일', '14:00', '22:00'), q('e3', day(4), '이제일', '14:00', '21:00'),
    q('e4', day(5), '이제일', '06:00', '14:00'), q('e5', day(6), '이제일', '22:00', '00:00'), q('e6', day(5), '이제일', '00:00', '08:00'),
    q('e7', day(1), '이제일', '17:00', ''),   // still open: no pattern
    q('e8', day(2), '김성휘', '14:00', '20:00'), q('e9', day(120), '김성휘', '09:00', '15:00')]) + ')');
  ok('Q2 the most frequent 퇴근 per 출근', e['이제일']['14:00'] === '22:00' && e['이제일']['06:00'] === '14:00', e);
  ok('Q2 a night in two rows ends in the morning; an open shift and an old one give nothing', e['이제일']['22:00'] === '08:00' && !e['이제일']['17:00'] && !e['김성휘']['09:00'], e);
  ok('Q2 everyone\'s pattern under *, a worker keeps their own', e['*']['14:00'] === '22:00' && e['김성휘']['14:00'] === '20:00', e);
}

// ----- R. 원가 (owner, 2026-12-03): a third tag only 관리자 / 매니저 give; private like 취식. 보기 기준 for the owner's account -----
{
  exec("GRADES = { '김성휘': '관리자', '전병훈': '매니저' }");
  Object.keys(cache).filter(k => k.startsWith('pwfail_')).forEach(k => delete cache[k]);
  const A = '25377';
  const adm = staffApi(A, 'login', ['김성휘', 'new-admin-pw']).token, mgr = staffApi(A, 'login', ['전병훈', '0000']).token;
  const ln = (k, nm) => ['r-' + k, day(1), day(1) + ' 13:0' + k + ':00', nm, 'r' + k, '간편식', 1, 400, 400, 800, 800, '80' + k, '', '', '', '', mon, '', k === 3 ? '저회전' : ''];
  items.data.push(ln(1, '샌드위치R'), ln(2, '요구르트R'), ln(3, '저회전R'));
  const rowR = k => items.data.findIndex(x => x[0] === 'r-' + k) + 1;
  ok('R a 직원 cannot give 원가', denied(() => staffApi(A, 'setTag', [rowR(1), 'r-1', '원가', '이직원', mon, '', '이직원', '']), /관리자 · 매니저만/) && items.data[rowR(1) - 1][12] === '');
  r = staffApi(A, 'setTag', [rowR(1), 'r-1', '원가', '김성휘', mon, '', '김성휘', adm]);
  const r1 = items.data[rowR(1) - 1];
  ok('R a 관리자 gives 원가: full name in 등록이름 and 직원', r1[12] === '원가' && r1[13] === '김성휘' && r1[14] === '김성휘' && r.rows.some(x => x[1] === 'r-1' && x[8] === '원가'), r1);
  staffApi(A, 'setTag', [rowR(3), 'r-3', '원가', '전병훈', mon, '', '전병훈', mgr]);
  ok('R a 매니저 gives 원가 on a 저회전 line', items.data[rowR(3) - 1][12] === '원가' && items.data[rowR(3) - 1][13] === '전병훈');
  const wk = staffApi(A, 'getMonth', [mon, '', true, '이직원', '']);
  ok('R 직원: other people\'s 원가 lines hidden, untagged kept', !wk.rows.some(x => x[1] === 'r-1' || x[1] === 'r-3') && wk.rows.some(x => x[1] === 'r-2'), wk.rows.map(x => [x[1], x[8]]));
  const mg = staffApi(A, 'getMonth', [mon, '', true, '전병훈', mgr]);
  ok('R 매니저 sees everyone\'s 원가', ['r-1', 'r-3'].every(k => mg.rows.some(x => x[1] === k && x[8] === '원가')));
  const other = staffApi(bStore, 'getMonth', [mon, '', true, '김성휘', adm]).others.find(o => o.id === A);
  const kr = other.eat.rows.find(c => c[0] === '김성휘'), jr = other.eat.rows.find(c => c[0] === '전병훈');
  ok('R other store totals carry 원가 columns (not 취식, not 미등록)', kr && kr[5] === 1 && kr[6] === 400 && jr && jr[5] === 1 && jr[6] === 400, other.eat);
  const wOther = staffApi(bStore, 'getMonth', [mon, '', true, '이직원', '']).others.find(o => o.id === A);
  ok('R 직원 in the other store: no one else\'s 원가 numbers', wOther.eat.rows.every(c => c[0] === '이직원' || (!c[5] && !c[6])), wOther.eat.rows);
  ok('R a 직원 cannot change a 관리자\'s 원가', denied(() => staffApi(A, 'setTag', [rowR(1), 'r-1', '', '이직원', mon, '', '이직원', '']), /등록한 항목/));
  // a closed month: 원가 goes into 월별 마감 H / I and moves with a late tag
  items.data.push(['OLDR-1', '2019-05-31', '2019-05-31 10:00:00', '도시락R', 'or1', '간편식', 1, 900, 900, 1500, 1500, 'OR1', '원가', '김성휘', '김성휘', '', '2019-05', '', ''],
    ['OLDR-2', '2019-05-31', '2019-05-31 11:00:00', '라면R', 'or2', '간편식', 2, 300, 600, 500, 1000, 'OR2', '', '', '', '', '2019-05', '', '']);
  out = exec("inStore_(STORES[0], function () { return closeMonth_('2019-05'); })");
  const cl = doc.getSheetByName('월별 마감');
  const crow = name => cl.data.find(x => x[0] === '2019-05' && x[1] === name);
  ok('R 월별 마감 has the 원가 headers and numbers', cl.data[0][7] === '원가 수량' && cl.data[0][8] === '원가 금액' && crow('김성휘') && crow('김성휘')[7] === 1 && crow('김성휘')[8] === 900 && crow('김성휘')[5] === 0 && /원가 900원/.test(out), [cl.data[0], crow('김성휘'), out]);
  let jc = staffApi(A, 'getMonth', ['2019-05', '', true, '김성휘', adm]).closed;
  ok('R closed rows carry 원가 to the page', JSON.stringify(jc.rows.find(c => c[0] === '김성휘')) === JSON.stringify(['김성휘', 0, 0, 0, 0, 1, 900, 0]) && jc.todo[1] === 600, jc);
  staffApi(A, 'setTag', [items.data.findIndex(x => x[0] === 'OLDR-2') + 1, 'OLDR-2', '원가', '김성휘', '2019-05', '', '김성휘', adm]);
  jc = staffApi(A, 'getMonth', ['2019-05', '', true, '김성휘', adm]).closed;
  ok('R late 원가 tag on a closed month: 미등록 -> 원가', JSON.stringify(jc.rows.find(c => c[0] === '김성휘')) === JSON.stringify(['김성휘', 0, 0, 0, 0, 3, 1500, 0]) && jc.todo[0] === 0, jc);
  staffApi(A, 'setTag', [items.data.findIndex(x => x[0] === 'OLDR-1') + 1, 'OLDR-1', '취식', '김성휘', '2019-05', '', '김성휘', adm]);
  staffApi(A, 'setTag', [items.data.findIndex(x => x[0] === 'OLDR-2') + 1, 'OLDR-2', '', '', '2019-05', '', '김성휘', adm]);
  jc = staffApi(A, 'getMonth', ['2019-05', '', true, '김성휘', adm]).closed;
  ok('R 원가 -> 취식 and 원가 cleared move the closed numbers back', JSON.stringify(jc.rows.find(c => c[0] === '김성휘')) === JSON.stringify(['김성휘', 0, 0, 1, 900, 0, 0, 1500]) && jc.todo[0] === 2 && jc.todo[1] === 600, jc);
  // 보기 기준 (owner only): account = sees everything; name = the picked name decides
  out = post({ fn: 'getInit', args: ['', ''], store: A, dev: ownDev });
  ok('R owner getInit says the view (Google 계정 by default)', out.ok && out.r.admin.view === 'account', out.r && out.r.admin);
  out = post({ fn: 'setOwnerView', args: ['name'], dev: staffDev });
  ok('R staff: setOwnerView refused', out.ok === false && /^\[관리자\]/.test(out.err) && !props.OWNER_VIEW, out);
  out = post({ fn: 'setOwnerView', args: ['boss'], dev: ownDev });
  ok('R an unknown view is refused', out.ok === false && !props.OWNER_VIEW, out);
  const asOwner = who => post({ fn: 'getMonth', args: [mon, '', true, who, ''], store: A, dev: ownDev }).r;
  let o = asOwner('이직원');
  ok('R account view: the owner sees everything whatever name is picked', o.own === undefined && ['r-1', 'r-3', 'p-1'].every(k => o.rows.some(x => x[1] === k)));
  out = post({ fn: 'setOwnerView', args: ['name'], dev: ownDev });
  ok('R owner turns on 이름 기준', out.ok && out.r.view === 'name' && props.OWNER_VIEW === 'name' && post({ fn: 'getInit', args: ['', ''], store: A, dev: ownDev }).r.admin.view === 'name', out);
  o = asOwner('이직원');
  ok('R name view + a 직원 name: only that person\'s 취식 / 원가, no password asked', o.own === '이직원' && !o.rows.some(x => (x[8] === '취식' || x[8] === '원가') && x[9] !== '이직원') && o.rows.some(x => x[8] === '폐기'), o.rows.map(x => [x[1], x[8], x[9]]));
  o = asOwner('김성휘');
  ok('R name view + a 관리자 name: everything', o.own === undefined && ['r-1', 'r-3', 'p-4'].every(k => o.rows.some(x => x[1] === k)));
  o = asOwner('');
  ok('R name view, no name picked: no 취식 / 원가 at all', o.own === '' && !o.rows.some(x => x[8] === '취식' || x[8] === '원가'));
  ok('R name view does not reach other accounts or keyless calls', staffApi(A, 'getMonth', [mon, '', true, '김성휘', adm]).own === undefined && staffApi(A, 'getMonth', [mon, '', true, '김성휘', 'bad']).own === '');
  out = post({ fn: 'setOwnerView', args: ['account'], dev: ownDev });
  ok('R owner back to Google 계정', out.ok && out.r.view === 'account' && !('OWNER_VIEW' in props) && asOwner('이직원').own === undefined, out);
  exec("GRADES = {}");
}

// ----- S. 취식 원가 / 매가로 보기 (owner, 2026-12-03): one choice per full name; 월별 마감 J = 취식 매가 -----
{
  exec("GRADES = { '김성휘': '관리자', '전병훈': '매니저' }");
  Object.keys(cache).filter(k => k.startsWith('pwfail_')).forEach(k => delete cache[k]);
  const A = '25377';
  const adm = staffApi(A, 'login', ['김성휘', 'new-admin-pw']).token;
  const mp = (st, who) => (staffApi(st, 'getInit', ['', '']).members.find(m => m.full === who) || {}).mp;
  ok('S default: 원가 (no mp)', mp(A, '김성휘') === undefined && mp(A, '이직원') === undefined);
  ok('S an unknown mode is refused', denied(() => staffApi(A, 'setEatPrice', ['이직원', '', 'x']), /알 수 없는 보기/));
  ok('S a name with a password needs its token', denied(() => staffApi(A, 'setEatPrice', ['김성휘', 'bad', 'm']), /비밀번호/) && !props['EAT_MAGA|김성휘']);
  const v0 = staffApi(A, 'getInit', ['', '']).version;
  r = staffApi(A, 'setEatPrice', ['김성휘', adm, 'm']);
  ok('S 관리자 turns on 매가: saved per full name, members say so, version moves', props['EAT_MAGA|김성휘'] === '1' && r.mp === true && r.members.find(m => m.full === '김성휘').mp === true && !r.members.find(m => m.full === '이직원').mp && staffApi(A, 'getInit', ['', '']).version !== v0, r);
  ok('S the choice follows the name to the other store', mp(bStore, '김성휘') === true);
  r = staffApi(A, 'setEatPrice', ['이직원', '', 'm']);
  ok('S a 직원 without a password sets their own', props['EAT_MAGA|이직원'] === '1' && mp(A, '김성휘') === true);
  staffApi(A, 'setEatPrice', ['이직원', '', 'w']);
  r = staffApi(A, 'setEatPrice', ['김성휘', adm, 'w']);
  ok('S back to 원가 removes the property', !('EAT_MAGA|김성휘' in props) && !('EAT_MAGA|이직원' in props) && r.mp === false && !r.members.some(m => m.mp), r.members);
  // a month closed before 취식 매가: J is filled once from the lines, other columns untouched
  const cl = doc.getSheetByName('월별 마감');
  items.data.push(['OLDS-1', '2019-03-31', '2019-03-31 10:00:00', '김밥S', 'os1', '간편식', 2, 500, 1000, 900, 1800, 'OS1', '취식', '김성휘', '김성휘', '', '2019-03', '', '']);
  cl.data.push(['2019-03', '김성휘', 0, 0, 2, 777, '2019-04-02 00:04', 0, 0], ['2019-03', '(미등록)', 0, 0, '', '', '2019-04-02 00:04', '', '']);
  cl.data[0] = cl.data[0].slice(0, 9);
  delete props.CLOSE_MAGA;
  exec('closeAll_()');
  const srow = cl.data.find(x => x[0] === '2019-03' && x[1] === '김성휘'), trow = cl.data.find(x => x[0] === '2019-03' && x[1] === '(미등록)');
  ok('S old closed month: J header added and filled once, 취식 원가 kept', cl.data[0][9] === '취식 매가' && srow[9] === 1800 && srow[5] === 777 && (trow[9] === undefined || trow[9] === '') && props.CLOSE_MAGA === '1', [cl.data[0], srow, trow]);
  const jc = staffApi(A, 'getMonth', ['2019-03', '', true, '김성휘', adm]).closed;
  ok('S closed rows carry 취식 매가 to the page', JSON.stringify(jc.rows.find(c => c[0] === '김성휘')) === JSON.stringify(['김성휘', 0, 0, 2, 777, 0, 0, 1800]), jc);
  srow[9] = 5;
  exec('closeAll_()');
  ok('S fill runs only once per store', srow[9] === 5);
  srow[9] = 1800;
  const wk = staffApi(A, 'getMonth', ['2019-03', '', true, '이직원', '']).closed;
  ok('S a 직원 does not get other people\'s 취식 매가', !wk.rows.some(c => c[0] === '김성휘' && c[7]), wk);
  exec("GRADES = {}");
}


// ----- V. leaving Apps Script: the move switches (FROZEN, MOVED_TO, vmDump, vmLoad; docs/DEVNOTES.md → The VM) -----
{
  exec("VM_KEY_HASH = b64_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'test-key', Utilities.Charset.UTF_8))");
  const vmPost = (fn, args) => post({ fn, args });
  let r = vmPost('vmState', ['wrong']);
  ok('V a wrong move key is refused', !r.ok && /이사 열쇠/.test(r.err), r);
  r = exec("try { google_run_vmFreeze } catch (e) { 'none' }");
  ok('V the vm functions are not top-level (no google.script.run)', r === 'none' && typeof S.vmFreeze === 'undefined' && typeof S.vmDump === 'undefined');
  r = vmPost('vmDump', ['test-key', false]);
  ok('V a dump needs the freeze first', !r.ok && /vmFreeze/.test(r.err), r);
  r = vmPost('vmFreeze', ['test-key', true]);
  ok('V freeze', r.ok && r.r.frozen === true && props.FROZEN === '1', r);
  const ver0 = props.VER;
  r = post({ fn: 'getMonth', args: [mon, ''], store: '25377' });
  ok('V frozen: reads still answer', r.ok && r.r && Array.isArray(r.r.rows), r.err);
  r = post({ fn: 'setTag', args: [2, 'x', '취식', '김성휘', mon, '', '', ''], store: '25377' });
  ok('V frozen: a write answers the 점검 message', !r.ok && r.err === S.VM_FROZEN_MSG, r);
  const fetches = log.fetch.length;
  props.LIVE_AT = '0';
  r = post({ fn: 'refreshNow', args: [], store: '25377' });
  ok('V frozen: refreshNow answers without importing or writing', r.ok && r.r && log.fetch.length === fetches && props.LIVE_AT === '0' && props.VER === ver0, r);
  let thrown = ''; try { exec("api('25377', 'saveShift', ['', '" + day(1) + "', '김성휘', '09:00', '10:00', '', '" + mon + "', ''])"); } catch (e) { thrown = e.message; }
  ok('V frozen: the /exec page (api) is held too', thrown === S.VM_FROZEN_MSG, thrown);
  ok('V frozen: triggers do nothing', /점검/.test(String(exec("nightly({ triggerUid: 'id-nightly' })"))) && exec("liveTick({ triggerUid: 'id-liveTick' })") === undefined && log.fetch.length === fetches);
  r = vmPost('vmDump', ['test-key', false]);
  const dumpItems = r.ok && r.r.sheets.find(x => x.name === '폐기목록');
  ok('V dump: every sheet, values + display + formats, properties without FROZEN', r.ok && r.r.sheets.length === sheets.length && dumpItems && dumpItems.values.length === items.data.length &&
    dumpItems.display.length === dumpItems.values.length && dumpItems.formats.length === dumpItems.values.length && r.r.props.BGF_PW === props.BGF_PW && !('FROZEN' in r.r.props), r.err || r.r.sheets.map(x => x.name));
  const dump = r.r;
  // move: Apps Script forwards everything to the VM, triggers gone, the file renamed (archive)
  r = vmPost('vmMove', ['test-key', 'https://vm.test/api']);
  ok('V move: forwarded from now on, triggers gone, unfrozen, renamed', r.ok && props.MOVED_TO === 'https://vm.test/api' && !('FROZEN' in props) && log.triggers.length === 0 && /보관/.test(doc.getName()), [r, log.triggers, doc.getName()]);
  S.__vmAnswer = '{"ok":true,"r":{"from":"vm"}}';
  const body = { fn: 'getMonth', args: [mon, ''], store: '31949', dev: 'k' };
  const raw = exec('doPost({ postData: { contents: ' + JSON.stringify(JSON.stringify(body)) + ' } })').text;
  ok('V moved: doPost hands the body to the VM unchanged and returns its answer', raw === S.__vmAnswer && log.forward[log.forward.length - 1] === JSON.stringify(body), [raw, log.forward]);
  r = exec("api('31949', 'getInit', ['', ''], 'dev1')");
  ok('V moved: the /exec page (api) is forwarded too', r && r.from === 'vm' && JSON.parse(log.forward[log.forward.length - 1]).fn === 'getInit');
  S.__vmAnswer = '{"ok":false,"err":"no"}';
  thrown = ''; try { exec("api('31949', 'getInit', ['', ''], 'dev1')"); } catch (e) { thrown = e.message; }
  ok('V moved: a refusal from the VM comes back as an error', thrown === 'no', thrown);
  const g = exec("doGet({ parameter: { allow: 'a@b.c', s: 'sig' } })").getContent();
  ok('V moved: an old 허용 mail link points at the VM', /https:\/\/vm\.test\/exec\?allow=a%40b\.c&amp;s=sig|https:\/\/vm\.test\/exec\?allow=a%40b\.c&s=sig/.test(g), g);
  log.triggers.push('nightly');
  ok('V moved: the nightly trigger does nothing here', /옮겨서/.test(String(exec("nightly({ triggerUid: 'id-nightly' })"))));
  log.triggers.splice(log.triggers.indexOf('nightly'), 1);
  // rollback: serve here again, the VM's data loaded back while frozen
  r = vmPost('vmMove', ['test-key', '']);
  ok('V rollback: served here again, triggers back, name back', r.ok && !('MOVED_TO' in props) && log.triggers.indexOf('nightly') >= 0 && log.triggers.indexOf('liveTick') >= 0 && doc.getName() === '직원 취식 목록', [r, log.triggers]);
  r = vmPost('vmLoad', ['test-key', dump]);
  ok('V load needs the freeze', !r.ok && /vmFreeze/.test(r.err));
  vmPost('vmFreeze', ['test-key', true]);
  const changed = JSON.parse(JSON.stringify(dump));
  changed.sheets.find(x => x.name === '폐기목록').values[1][12] = '폐기';
  changed.sheets.find(x => x.name === '폐기목록').values[1][13] = '성휘';
  changed.props.NEW_ON_VM = 'x'; changed.props.BAK_D1 = 'vmfile';
  const keep = props.BAK_D1;
  r = vmPost('vmLoad', ['test-key', changed]);
  ok('V rollback load: the VM\'s rows and properties come back (BAK_* kept), versions move', r.ok && items.data[1][12] === '폐기' && items.data[1][13] === '성휘' && props.NEW_ON_VM === 'x' && props.BAK_D1 === keep && props.VER !== ver0, [r, items.data[1]]);
  r = vmPost('vmFreeze', ['test-key', false]);
  r = post({ fn: 'getMonth', args: [mon, ''], store: '25377' });
  ok('V unfrozen: serves as before', r.ok && !('FROZEN' in props));
  delete props.NEW_ON_VM; delete S.__vmAnswer;
}

// ----- V2. the VM's mail relay (vmMailKey / vmMail): Apps Script mails the owner for the VM, signed with MAIL_KEY -----
{
  const crypto = require('crypto');
  const MK = 'ab'.repeat(32);
  const sign = (at, subj, body, key) => crypto.createHmac('sha256', key || MK).update(at + '|' + subj + '|' + body, 'utf8').digest('base64url');
  const relay = (args) => post({ fn: 'vmMail', args });
  let at = Date.now(), r = relay([at, sign(at, 'a', 'b'), 'a', 'b']);
  ok('V2 relay off without MAIL_KEY', !r.ok && /꺼져/.test(r.err), r);
  r = post({ fn: 'vmMailKey', args: ['wrong', MK] });
  ok('V2 mail key needs the move key', !r.ok && /이사 열쇠/.test(r.err), r);
  r = post({ fn: 'vmMailKey', args: ['test-key', 'short'] });
  ok('V2 a malformed mail key is refused', !r.ok && !props.MAIL_KEY, r);
  r = post({ fn: 'vmMailKey', args: ['test-key', MK] });
  ok('V2 mail key set', r.ok && props.MAIL_KEY === MK, r);
  const n0 = log.mail.length, subj = '[직원 취식 목록] 접근 요청: x@y', body = '허용: https://vm/exec?allow=1\n끝';
  at = Date.now();
  r = relay([at, sign(at, subj, body, 'cd'.repeat(32)), subj, body]);
  ok('V2 a wrong signature is refused, nothing sent', !r.ok && /서명/.test(r.err) && log.mail.length === n0, r);
  const old = Date.now() - 11 * 60 * 1000;
  r = relay([old, sign(old, subj, body), subj, body]);
  ok('V2 an old request is refused', !r.ok && /시간/.test(r.err), r);
  r = relay([at, sign(at, subj, body), subj, body, true]);
  ok('V2 dry run: checked, nothing sent', r.ok && r.r.dry === true && log.mail.length === n0, r);
  at += 1;
  r = relay([at, sign(at, subj, body), subj, body]);
  ok('V2 a signed mail goes out (to the owner)', r.ok && log.mail.length === n0 + 1 && log.mail[n0] === subj, [r, log.mail.slice(n0)]);
  r = relay([at, sign(at, subj, body), subj, body]);
  ok('V2 the same signature only once', !r.ok && /이미/.test(r.err) && log.mail.length === n0 + 1, r);
  r = post({ fn: 'vmMailKey', args: ['test-key', ''] });
  ok('V2 relay off again', r.ok && !('MAIL_KEY' in props), r);
}

// ----- W. 사장님 관리 (2026-12-04): the spreadsheet menu and the owner's hand edits, in the app (owner's key only) -----
{
  const A = '25377', B = '31949';
  exec("setAccount_('staff@gmail.com', 'ok')");
  const own = exec("accDev_('o@x')"), stf = exec("accDev_('staff@gmail.com')");
  const call = (fn, args, dev, store) => post({ fn, args, store: store || A, dev });
  const dlNow = () => items.data, dwNow = () => doc.getSheetByName('두왕점 폐기목록').data;
  const refused = /^\[(관리자|접근)\]/;
  // every admin call refuses a staff key (and no key), and changes nothing
  const before = JSON.stringify([props.DEV_PW_HASH, props.ACCESS_KEY, props.LIVE_OFF, props.BGF_PW_31949, props.BAK_H]);
  const calls = [['adminInfo', []], ['adminSetBgfPw', [B, 'x-pw']], ['adminImport', ['today', '', '', '']], ['adminReclose', [A, '2020-01']], ['adminLive', [false]], ['adminBackup', []],
    ['adminRestore', ['H', null]], ['adminDevPw', ['abcd']], ['adminClearPw', ['김성휘']], ['adminRevokeAll', []], ['adminExport', []]];
  const bad = calls.filter(([f, a]) => [stf, undefined].some(d => { const o = call(f, a, d); return o.ok !== false || !refused.test(o.err); }));
  ok('W every admin call refuses a staff key and no key', bad.length === 0, bad);
  ok('W ... and changed nothing', before === JSON.stringify([props.DEV_PW_HASH, props.ACCESS_KEY, props.LIVE_OFF, props.BGF_PW_31949, props.BAK_H]));
  ok('W the admin calls are in the API list, adminInfo / adminExport still answer while frozen', calls.every(([f]) => exec("Object.prototype.hasOwnProperty.call(apiFns_(), '" + f + "')")) && exec("VM_READ_FNS_.indexOf('adminInfo') >= 0 && VM_READ_FNS_.indexOf('adminExport') >= 0"));
  // adminInfo
  out = call('adminInfo', [], own);
  const info = out.r || {};
  ok('W adminInfo: shape', out.ok && info.host === 'apps-script' && info.liveOff === false && info.devPw === false && info.stores.length === 3 && info.stores[0].id === A && info.stores[1].id === B && info.stores[2].id === 'gs-sinjeong' && info.stores[2].wait === 'adapter' &&
    info.stores.every(s => ['name', 'short', 'chain', 'wait', 'system', 'liveOk', 'liveErr', 'closed'].every(k => k in s)) && info.stores[0].wait === '' && info.stores[0].system === 'BGF 점포시스템' &&
    typeof info.stores[0].liveOk === 'number' && Array.isArray(info.backups) && Array.isArray(info.log) && info.log.length <= 15, out.err || info);
  // 전산 password: like the menu, checked at once, never echoed
  BGF.pw[B] = 'w-pw';
  out = call('adminSetBgfPw', [B, ' w-pw '], own);
  ok('W adminSetBgfPw: stored, login checked, the password not in the answer', out.ok && out.r.ok === true && /^로그인 확인 완료 \(울산두왕점\)/.test(out.r.text) && props.BGF_PW_31949 === 'w-pw' && !JSON.stringify(out).includes('w-pw'), out);
  out = call('adminSetBgfPw', [B, 'wrong-pw'], own);
  ok('W adminSetBgfPw: a wrong one is saved but reported', out.ok && out.r.ok === false && /^비밀번호는 저장했지만 로그인 확인에 실패했어요: /.test(out.r.text) && props.BGF_PW_31949 === 'wrong-pw' && !JSON.stringify(out).includes('wrong-pw'), out);
  out = call('adminSetBgfPw', [B, 'w-pw'], own);
  ok('W adminSetBgfPw: and fixed again', out.r.ok === true);
  ok('W adminSetBgfPw: empty / unknown store refused', ['  ', 'x'.repeat(65)].every(p => call('adminSetBgfPw', [B, p], own).ok === false) && call('adminSetBgfPw', ['nope', 'a'], own).ok === false && call('adminSetBgfPw', ['gs-sinjeong', 'a'], own).ok === false);
  // import: today (one store / all), yesterday (no backup), range, jeo
  BGF.slips[A].push(slip('W100', '04', 0, ['둘리 W오늘'])); BGF.slips[B].push(slip('W200', '04', 0, ['두왕 W오늘']));
  out = call('adminImport', ['today', A, '', ''], own);
  ok('W adminImport today: one store', out.ok && /^CU 울산둘리점: 새 품목 1건 추가/.test(out.r) && dlNow().some(x => x[3] === '둘리 W오늘') && !dwNow().some(x => x[3] === '두왕 W오늘'), out);
  out = call('adminImport', ['today', '', '', ''], own);
  ok('W adminImport today: every store', out.ok && /CU 울산둘리점: 새 품목 0건/.test(out.r) && /CU 울산두왕점: 새 품목 1건/.test(out.r) && dwNow().some(x => x[3] === '두왕 W오늘'), out);
  BGF.slips[A].push(slip('W101', '04', 1, ['둘리 W어제'])); BGF.slips[B].push(slip('W201', '04', 1, ['두왕 W어제']));
  const nBak = exec('backupList_().length'), mails = log.mail.length;
  out = call('adminImport', ['yesterday', '', '', ''], own);
  ok('W adminImport yesterday: both stores, no backup', out.ok && out.r.includes(ymd(2) + '~' + ymd(1)) && dlNow().some(x => x[3] === '둘리 W어제') && dwNow().some(x => x[3] === '두왕 W어제') && exec('backupList_().length') === nBak && !/백업/.test(out.r), out);
  BGF.slips[A].push(slip('W102', '04', 4, ['둘리 W나흘전'])); BGF.slips[B].push(slip('W202', '04', 4, ['두왕 W나흘전']));
  out = call('adminImport', ['range', A, ymd(5), ymd(3)], own);
  ok('W adminImport range: one store', out.ok && out.r.includes(ymd(5) + '~' + ymd(3)) && dlNow().some(x => x[3] === '둘리 W나흘전') && !dwNow().some(x => x[3] === '두왕 W나흘전'), out);
  out = call('adminImport', ['range', '', ymd(5), ''], own);
  ok('W adminImport range: no end = that day, every store', out.ok && out.r.includes(ymd(5) + '~' + ymd(5)) && /CU 울산두왕점/.test(out.r), out);
  const badImp = [['range', A, '2026-1-1', ''], ['range', A, ymd(2), ymd(5)], ['range', A, '20200101', '20201231'], ['range', 'nope', ymd(3), ymd(3)], ['range', 'gs-sinjeong', ymd(3), ymd(3)], ['x', '', '', '']];
  ok('W adminImport: bad dates / a store that cannot import / unknown kind refused', badImp.every(a => call('adminImport', a, own).ok === false), badImp.map(a => call('adminImport', a, own).err));
  out = call('adminImport', ['jeo', '', '', ''], own);
  ok('W adminImport jeo: first store', out.ok && /저회전/.test(out.r), out);
  // 월 마감 다시 하기
  const tgt = exec('closeTarget_()');
  out = call('adminReclose', [B, tgt], own);
  ok('W adminReclose: the closed month is written again', out.ok && out.r.startsWith(tgt + ' 마감') && doc.getSheetByName('두왕점 월별 마감').data.some(r => r[0] === tgt), out);
  ok('W adminReclose: this month / a bad month / an unknown store refused', [[A, exec("Utilities.formatDate(new Date(), TZ, 'yyyy-MM')")], [A, '2026-1'], ['nope', tgt]].every(a => call('adminReclose', a, own).ok === false));
  // 실시간 가져오기
  out = call('adminLive', [false], own);
  ok('W adminLive off', out.ok && out.r.liveOff === true && props.LIVE_OFF === '1', out);
  out = call('adminLive', [true], own);
  ok('W adminLive on', out.ok && out.r.liveOff === false && !('LIVE_OFF' in props) && exec("gget_('LIVE_TRIGGER')") !== undefined, out);
  // developer password
  out = call('adminDevPw', ['abc'], own);
  ok('W adminDevPw: too short refused', out.ok === false);
  out = call('adminDevPw', ['dev-pw-1'], own);
  ok('W adminDevPw: set', out.ok && out.r.devPw === true && props.DEV_PW_HASH === exec("devHash_('dev-pw-1')") && !JSON.stringify(out).includes('dev-pw-1'), out);
  out = call('adminDevPw', ['', ], own);
  ok('W adminDevPw: removed', out.ok && out.r.devPw === false && !('DEV_PW_HASH' in props), out);
  // 직원 비밀번호 지우기
  staffApi(A, 'addMember', ['W직원']); staffApi(A, 'addMember', ['W타인']);   // W타인: a name without a password for the non-owner's calls
  staffApi(A, 'setPassword', ['W직원', '', 'w-pass1']);
  ok('W the member has a password now', staffApi(A, 'getInit', ['', '']).members.find(m => m.full === 'W직원').hasPw === true);
  out = call('adminClearPw', ['W직원'], own);
  ok('W adminClearPw: the same text as the menu, password gone', out.ok && out.r === 'W직원 님 비밀번호를 모든 점포에서 지웠어요.' && staffApi(A, 'getInit', ['', '']).members.find(m => m.full === 'W직원').hasPw === false, out);
  ok('W adminClearPw: empty / unknown name refused', call('adminClearPw', [''], own).ok === false && call('adminClearPw', ['없는사람'], own).ok === false);
  // the owner's hand edits: tags and shifts of other workers
  const wline = (k, type, who, member) => ['w-' + k, day(1), day(1) + ' 12:0' + k + ':00', '품목W' + k, 'w' + k, '간편식', 1, 500, 500, 900, 900, '70' + k, type, who, member, '', mon, '', ''];
  dlNow().push(wline(1, '취식', '이직원', '이직원'), wline(2, '폐기', '직원', '박직원'));
  const tagOf = k => { const r = dlNow().find(x => x[0] === k); return [r[12], r[14]]; };
  out = call('setTag', [0, 'w-1', '', 'W타인', mon, '', 'W타인', ''], stf);
  ok('W a non-owner cannot clear another worker\'s tag', out.ok === false && /이직원 님이 등록한 항목/.test(out.err) && tagOf('w-1')[0] === '취식', out);
  out = call('setTag', [0, 'w-1', '', '김성휘', mon, '', '김성휘', ''], own);
  ok('W the owner clears another worker\'s tag', out.ok && tagOf('w-1')[0] === '' && tagOf('w-1')[1] === '', out.err);
  out = call('setTag', [0, 'w-2', '취식', 'W타인', mon, '', 'W타인', ''], stf);
  ok('W a non-owner cannot change another worker\'s tag', out.ok === false && tagOf('w-2')[0] === '폐기', out);
  out = call('setTag', [0, 'w-2', '취식', '김성휘', mon, '', '김성휘', ''], own);
  ok('W the owner changes another worker\'s tag (it is then the picked name\'s)', out.ok && tagOf('w-2')[0] === '취식' && tagOf('w-2')[1] === '김성휘', out.err || tagOf('w-2'));
  staffApi(A, 'saveShift', ['', day(6), '이직원', '09:00', '12:00', '', '', '']);
  staffApi(A, 'saveShift', ['', day(6), '이직원', '15:00', '16:00', '', '', '']);
  const shiftOf = (d, st) => exec('readShifts_()').find(s => s.member === '이직원' && s.date === d && s.start === st);
  const sk = shiftOf(day(6), '09:00').key;
  out = call('saveShift', [sk, day(6), 'W타인', '09:00', '13:00', '', '', ''], stf);
  ok('W a non-owner cannot edit another worker\'s shift', out.ok === false && /다른 직원의 기록은 고칠 수 없어요/.test(out.err) && shiftOf(day(6), '09:00').end === '12:00', out);
  out = call('deleteShift', [sk, 'W타인', '', ''], stf);
  ok('W a non-owner cannot delete it', out.ok === false && /지울 수 없어요/.test(out.err) && !!shiftOf(day(6), '09:00'), out);
  out = call('saveShift', [sk, day(6), '이직원', '09:00', '13:00', '', '', ''], own);
  ok('W the owner edits it', out.ok && shiftOf(day(6), '09:00').end === '13:00', out.err);
  out = call('saveShift', [sk, day(6), '김성휘', '09:00', '14:00', '', '', ''], own);
  ok('W ... the row keeps its own worker whatever name the owner has picked', out.ok && shiftOf(day(6), '09:00').end === '14:00' && !exec('readShifts_()').some(s => s.member === '김성휘' && s.date === day(6)), out.err);
  out = call('saveShift', [sk, day(6), '이직원', '09:00', '16:00', '', '', ''], own);
  ok('W ... the other rules still hold (overlap)', out.ok === false && /겹쳐요/.test(out.err), out);
  out = call('saveShift', [sk, day(6), '이직원', '09:00', '25:00', '', '', ''], own);
  ok('W ... and the format', out.ok === false && /퇴근 시간/.test(out.err), out);
  out = call('deleteShift', [sk, '김성휘', '', ''], own);
  ok('W the owner deletes it', out.ok && !shiftOf(day(6), '09:00') && !!shiftOf(day(6), '15:00'), out.err);
  // 엑셀로 받기
  out = call('adminExport', [], own);
  const names = (out.r && out.r.sheets || []).map(s => s.name);
  ok('W adminExport: every sheet but the 월별 합계 ones, display values', out.ok && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(out.r.at) && names.includes('폐기목록') && names.includes('두왕점 직원') && names.includes('출근일지') && !names.some(x => /월별 합계/.test(x)) &&
    !!doc.getSheetByName('월별 합계') && out.r.sheets.find(s => s.name === '폐기목록').rows[0][0] === '키' && out.r.sheets.find(s => s.name === '폐기목록').rows.every(r => r.every(v => typeof v === 'string')), names);
  // 백업: now, and bring it back (the live rows after it go)
  out = call('adminBackup', [], own);
  ok('W adminBackup', out.ok && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(out.r.when) && out.r.sheets > 3 && !!props.BAK_H, out);
  out = call('adminInfo', [], own);
  ok('W adminInfo lists it (name without the prefix)', out.r.backups.some(b => b.slot === 'H' && b.name === '직접' && b.when) && out.r.log.length > 0 && out.r.log.length <= 15, out.r.backups);
  dlNow().push(wline(3, '', '', ''));
  ok('W ... a row made after the backup', dlNow().some(x => x[0] === 'w-3'));
  ok('W adminRestore: an unknown slot / a bad sheet list refused', call('adminRestore', ['ZZ', null], own).ok === false && call('adminRestore', ['H', 'x'], own).ok === false && call('adminRestore', ['H', ['없는 시트']], own).ok === false);
  out = call('adminRestore', ['H', null], own);
  ok('W adminRestore: the sheets come back, the live ones are kept in 되살리기 직전', out.ok && out.r.done.includes('폐기목록') && !dlNow().some(x => x[0] === 'w-3') && !!props.BAK_R, out);
  out = call('adminRestore', ['H', ['직원']], own);
  ok('W adminRestore: only the sheets asked for', out.ok && out.r.done.length === 1 && out.r.done[0] === '직원', out);
  // 모든 폰 다시 로그인: last, the old keys stop
  const key0 = props.ACCESS_KEY;
  out = call('adminRevokeAll', [], own);
  ok('W adminRevokeAll: a new key, the owner\'s old key stops', out.ok && out.r === true && props.ACCESS_KEY !== key0 && call('adminInfo', [], own).ok === false, out);
}

// ----- X. 인수인계 (owner, 2026-12-05): POS 인수인계 receipts from BGF 영수증 조회 (거래항목 22); 관리자 / 매니저 and the owner only -----
{
  const A = '25377', thisMon = fmt(now, 'KST', 'yyyy-MM'), today = fmt(now, 'KST', 'yyyy-MM-dd');
  const own = exec("accDev_('o@x')"), stf = exec("accDev_('staff@gmail.com')");
  const call = (fn, args, dev) => post({ fn, args, store: A, dev });
  // lines as BGF prints them (34 columns; spacing copied from a real receipt, shop details made up)
  const head = ['CU 테스트점', '사업자등록번호:0000000000', '', '25377   ' + today + '(금)  POS-01    ', '----------------------------------'];
  const full = (who, no, hm, nw, cash, stock, diff) => head.concat(['  POS 인수 인계', '신규 근무자 : ' + nw,
    '수       표            0         0', '50000 원 권            0         0', '10000 원 권            5    50,000', ' 5000 원 권           10    50,000',
    ' 1000 원 권           13    13,000', '  500 원 권           37    18,500', '  100 원 권           50     5,000', '   50 원 권           39     1,950',
    '   10 원 권           25       250', '----------------------------------', '현 금  합 계' + cash.padStart(22), '현 금  재 고' + stock.padStart(22),
    '과   부   족' + diff.padStart(22), '----------------------------------', '상품권오천원                    10', '상품권만  원                     7',
    '상품권삼만원                     0', '기        타                     0', '----------------------------------', '    문화상품권      결제      회입',
    '       5,000원         0         0', '      10,000원         1         0', '  쇼핑30,000원         0         0', '----------------------------------',
    '인계자 서명', '', '', '객층:00 담당:' + who + '   NO:' + no + ' ' + hm, '']);
  const blank = head.concat(['POS 인수인계', '객층:00 담당:박*원   NO:0965 07:30', '']);
  const rows = [];   // 06:40 counted again at 07:06 (same 신규 근무자, 26 min): only 07:06; a blank one at 07:30 doesn't hide 07:06; 07:50 is another 신규 근무자
  [full('이*원', '8401', '06:40', '01', '98,700', '138,650', '-39,950'), full('이*원', '8426', '07:06', '01', '138,700', '138,650', '50'), blank,
    full('박*원', '8500', '07:50', '02', '138,650', '138,650', '0'), full('박*원', '8833', '21:46', '02', '127,900', '131,900', '-4,000')]
    .forEach((lines, i) => lines.forEach(l => rows.push({ JNL_NO: String(i + 1), JNL_CODE: '[NOR]', JNL_CONT: l })));
  BGF.jnl = { '25377': rows };
  exec("GRADES = { '김성휘': '관리자' }");
  ['25377', '31949'].forEach(id => ['ho3', 'hr1'].forEach(k => exec("CacheService.getScriptCache().remove('" + k + "|" + id + "|" + thisMon + "')")));   // the earlier liveTick / liveImport_ calls kept a list already (hoRefresh_)
  const n0 = log.fetch.length;
  let h = call('getHandover', [thisMon, false, '김성휘', ''], own);
  const L = h.ok ? h.r.list : [];
  const req = log.fetch.slice(n0).find(f => f.u === '/stjs070/getJnlData');
  ok('X one 영수증 조회 call for the month: 거래항목 22, 전체인쇄, 1st..today', !!req && req.vars.strTradeItemCd === '22' && req.vars.strSvcID === 'getJnlDataAll' && req.vars.strSearchGubun === '2' &&
    req.vars.strSearchYmd === thisMon.replace('-', '') + '01' && req.vars.strSearchEYmd === today.replace(/-/g, '') && /STJS070_M0/.test(req.vars.GV_MENU_ID), req && req.vars);
  ok('X the owner gets the final receipts, newest first', h.ok && L.length === 3 && L.map(x => x.t).join() === '21:46,07:50,07:06' && h.r.month === thisMon && /^\d\d:\d\d$/.test(h.r.at) && h.r.wait === '', h);
  const a = L[2] || {};
  ok('X a receipt parsed: 담당, 번호, 현금 합계 / 재고 / 과부족', a.d === today && a.pos === '01' && a.no === '8426' && a.who === '이*원' && a.nw === '01' && a.cash === 138700 && a.stock === 138650 && a.diff === 50, a);
  ok('X ... 권종 (all 9), 상품권 and 문화상품권 (zero rows left out)', a.bills && a.bills.length === 9 && a.bills[0][0] === '수표' && JSON.stringify(a.bills[2]) === '["10,000원",5,50000]' && JSON.stringify(a.bills[8]) === '["10원",25,250]' &&
    JSON.stringify(a.vouchers) === '[["상품권오천원",10],["상품권만원",7]]' && JSON.stringify(a.gifts) === '[["10,000원",1,0]]', a);
  ok('X a negative 과부족; the count started again and the one without the count left out', L[0].diff === -4000 && L[0].cash === 127900 && L[1].no === '8500' && L[1].diff === 0 && !L.some(x => x.no === '8401' || x.diff === null), L);
  const blankP = exec("parseHandover_(" + JSON.stringify(blank) + ")");
  ok('X ... (a receipt printed without the count parses with cash / diff null)', blankP && blankP.cash === null && blankP.diff === null && blankP.who === '박*원', blankP);
  const LO = h.ok ? h.r.left || [] : [];
  ok("X the owner's account also gets the receipts left out: why, what replaced a redone one, the print of one without the count",
    LO.length === 2 && LO[0].why === 'nocount' && LO[0].t === '07:30' && (LO[0].raw || []).some(l => /POS 인수인계/.test(l)) &&
    LO[1].why === 'redone' && LO[1].no === '8401' && LO[1].redoneBy === today + '|01|8426' && !LO[1].raw, LO);
  const lw = call('getHandover', [thisMon, false, '이직원', ''], stf);
  ok('X ... nobody else does', lw.ok && lw.r.list.length === 3 && lw.r.left === undefined, lw);
  ok('X finalHandovers_: 60 min apart still counted again, 61 not; another POS is apart', exec(`(function () {
    var r = function (t, pos, nw) { return { d: '2026-12-01', t: t, pos: pos, no: t, nw: nw, diff: 0 }; };
    var a = finalHandovers_([r('10:00', '01', '01'), r('11:00', '01', '01'), r('11:00', '02', '01')]).map(function (h) { return h.t + h.pos; }).join();
    var b = finalHandovers_([r('10:00', '01', '01'), r('11:01', '01', '01')]).length;
    var c = finalHandovers_([{ d: '2026-11-30', t: '23:50', pos: '01', no: '1', nw: '01', diff: 0 }, { d: '2026-12-01', t: '00:10', pos: '01', no: '2', nw: '01', diff: 0 }]).length;
    return a === '11:0001,11:0002' && b === 2 && c === 1;
  })()`));
  ok('X finalHandovers_: two receipts in the same minute: the one BGF printed later (seq) is final, whatever the receipt number', exec(`(function () {
    var r = function (seq, no, diff) { return { d: '2026-12-07', t: '04:54', pos: '01', no: no, nw: '01', diff: diff, seq: seq }; };
    var a = finalHandovers_([r(1, '6294', -8100), r(2, '5888', 0)]), b = finalHandovers_([r(2, '5888', 0), r(1, '6294', -8100)]);
    return a.length === 1 && a[0].no === '5888' && a[0].diff === 0 && b.length === 1 && b[0].no === '5888';
  })()`));
  const n1 = log.fetch.length;
  h = call('getHandover', [thisMon, true, '김성휘', ''], own);
  ok('X kept: a second call (also a refresh right after) does not ask BGF', h.ok && h.r.list.length === 3 && log.fetch.length === n1);
  exec("HANDOVER_FRESH_S = 0");
  BGF.jnlErr = true;
  h = call('getHandover', [thisMon, true, '김성휘', ''], own);
  ok('X a refresh that fails keeps the last list and says why', h.ok && h.r.list.length === 3 && /전산에서 인수인계를 가져오지 못했어요/.test(h.r.err) && log.fetch.length > n1, h);
  BGF.jnlErr = false;
  h = call('getHandover', [thisMon, true, '김성휘', ''], own);
  ok('X ... and the next refresh reads BGF again', h.ok && h.r.err === '' && h.r.list.length === 3);
  exec("HANDOVER_FRESH_S = 30");
  BGF.jnlErr = true;
  h = call('getHandover', ['2001-01', false, '김성휘', ''], own);
  ok('X a month never read, BGF failing: an error, not an empty list', !h.ok && /가져오지 못했어요/.test(h.err), h);
  BGF.jnlErr = false;
  h = call('getHandover', ['2001-02', false, '김성휘', ''], own);
  ok('X an empty past month', h.ok && h.r.list.length === 0 && h.r.month === '2001-02', h);
  ok('X a future month asks nothing', call('getHandover', ['2999-01', false, '김성휘', ''], own).r.list.length === 0);
  // loading speed: only the last days are asked again, the older receipts come from the kept ones (hr1|)
  {
    const first = thisMon + '-01', dom = +today.slice(8), cacheDrop = k => exec("CacheService.getScriptCache().remove('" + k + "|25377|" + thisMon + "')");
    const saved = BGF.jnl['25377'];
    const oldRows = full('박*원', '7001', '21:00', '03', '100,000', '100,000', '0').map(l => l.replace(today, first)).map(l => ({ JNL_NO: '9', JNL_CODE: '[NOR]', JNL_CONT: l }));
    if (dom >= 4) {
      BGF.jnl['25377'] = saved.concat(oldRows);
      cacheDrop('ho3'); cacheDrop('hr1');
      let n = log.fetch.length;
      let g = call('getHandover', [thisMon, false, '김성휘', ''], own);
      let q = log.fetch.slice(n).filter(f => f.u === '/stjs070/getJnlData');
      ok('X nothing kept: the whole month is read, from the 1st', q.length === 1 && q[0].vars.strSearchYmd === first.replace(/-/g, '') && g.ok && g.r.list.length === 4, q);
      cacheDrop('ho3');
      n = log.fetch.length;
      g = call('getHandover', [thisMon, false, '김성휘', ''], own);
      q = log.fetch.slice(n).filter(f => f.u === '/stjs070/getJnlData');
      ok('X the receipts kept: only the last 2 days are read again, the old receipt still listed', q.length === 1 && q[0].vars.strSearchYmd === ymd(2) && q[0].vars.strSearchEYmd === ymd(0) &&
        g.ok && g.r.list.length === 4 && g.r.list.some(x => x.no === '7001' && x.d === first) && g.r.list.filter(x => x.d === today).length === 3, [q, g.r && g.r.list]);
      // nobody opened the tab for days: the kept answer is from the 1st, so the days between are read too
      exec("CacheService.getScriptCache().remove('ho3|25377|" + thisMon + "')");
      const kept = exec("bigGet_('hr1|25377|" + thisMon + "')");
      exec("bigPut_('hr1|25377|" + thisMon + "', " + JSON.stringify({ asOf: first.replace(/-/g, ''), full: Date.now(), list: kept.list }) + ", 600)");
      n = log.fetch.length;
      g = call('getHandover', [thisMon, false, '김성휘', ''], own);
      q = log.fetch.slice(n).filter(f => f.u === '/stjs070/getJnlData');
      ok('X ... kept from long ago: read again from 2 days before then (no day left out)', q.length === 1 && q[0].vars.strSearchYmd === first.replace(/-/g, '') && g.r.list.length === 4 && new Set(g.r.list.map(x => x.d + '|' + x.pos + '|' + x.no)).size === 4, q);
    }
    if (dom >= 4) {   // a kept answer whose last whole read is over 6 h old reads the whole month again; a pull to refresh (fresh) skips only the 2-min answer
      exec("HANDOVER_FRESH_S = 0");
      cacheDrop('ho3');
      let n = log.fetch.length;
      let g = call('getHandover', [thisMon, true, '김성휘', ''], own), q = log.fetch.slice(n).filter(f => f.u === '/stjs070/getJnlData');
      ok('X a pull to refresh asks BGF again but only for the last 2 days (no whole-month wait)', q.length === 1 && q[0].vars.strSearchYmd === ymd(2) && g.r.list.length === 4, q);
      exec("HANDOVER_FRESH_S = 30");
      cacheDrop('ho3');
      const kept = exec("bigGet_('hr1|25377|" + thisMon + "')");
      exec("bigPut_('hr1|25377|" + thisMon + "', " + JSON.stringify({ asOf: today.replace(/-/g, ''), full: Date.now() - 6 * 3600000 - 60000, list: kept.list }) + ", 600)");
      n = log.fetch.length;
      g = call('getHandover', [thisMon, false, '김성휘', ''], own); q = log.fetch.slice(n).filter(f => f.u === '/stjs070/getJnlData');
      ok('X a kept copy whose last whole read is over 6 h ago', q.length === 1 && q[0].vars.strSearchYmd === first.replace(/-/g, ''), q);
    }
    ok('X hoMerge_: an unread kept receipt survives an incremental read; one the new answer has again (same print) is not doubled, whatever its number', exec(`(function () {
      var u1 = { d: '', pos: '', no: '3', bad: true, diff: null, raw: ['a', 'x'] }, u2 = { d: '', pos: '', no: '3', bad: true, diff: null, raw: ['b'] };
      var m = hoMerge_([u1, u2, { d: '2026-12-01', pos: '01', no: '1' }], [{ d: '', pos: '', no: '1', bad: true, diff: null, raw: ['b'] }], '20261204');
      return m.length === 3 && m[0].raw[0] === 'a' && m[1].d === '2026-12-01' && m[2].raw[0] === 'b' && m[2].no === '1';
    })()`));
    if (dom >= 4) {   // an incremental read does not renew the kept copy's whole-read time (a poll every 2 min cannot postpone it)
      cacheDrop('ho3'); cacheDrop('hr1');
      call('getHandover', [thisMon, false, '김성휘', ''], own);
      const f0 = exec("bigGet_('hr1|25377|" + thisMon + "')").full;
      exec("HANDOVER_NOW_S = 0");
      call('getHandover', [thisMon, false, '김성휘', ''], own); cacheDrop('ho3');
      call('getHandover', [thisMon, false, '김성휘', ''], own);
      const f1 = exec("bigGet_('hr1|25377|" + thisMon + "')").full;
      exec("HANDOVER_NOW_S = 600");
      ok('X ... incremental reads keep the time of the last whole read', f0 > 0 && f1 === f0, [f0, f1]);
    }
    {   // the list is kept current in the background (hoRefresh_: liveImport_ + liveTick), so a plain read never waits for BGF
      const jn = () => log.fetch.filter(f => f.u === '/stjs070/getJnlData').length, ho3 = id => exec("bigGet_('ho3|" + id + "|" + thisMon + "')");
      cacheDrop('ho3'); cacheDrop('hr1');
      let n = jn();
      ok('X hoRefresh_: nothing kept: reads BGF once and keeps the answer', exec("useStore_('25377'), hoRefresh_()") === true && jn() === n + 1 && ho3('25377') && ho3('25377').list.length === 4, [n, jn()]);
      n = jn();
      ok('X ... kept under 90 s old: no BGF', exec("hoRefresh_()") === false && jn() === n);
      const k = ho3('25377');
      exec("bigPut_('ho3|25377|" + thisMon + "', " + JSON.stringify(Object.assign({}, k, { ms: Date.now() - 100000 })) + ", 600)");
      ok('X ... kept over 90 s old: reads again', exec("hoRefresh_()") === true && jn() === n + 1 && ho3('25377').ms > Date.now() - 20000, [n, jn()]);
      exec("bigPut_('ho3|25377|" + thisMon + "', " + JSON.stringify(Object.assign({}, k, { ms: Date.now() - 100000 })) + ", 600)");
      exec("gset_('LIVE_OFF', '1')");
      const off = exec("hoRefresh_()"), nOff = jn();
      exec("gdel_('LIVE_OFF')");
      ok('X ... 실시간 끄기 (LIVE_OFF): no background BGF read even when the kept list is old', off === false && nOff === n + 1, [off, nOff, n]);
      exec("bigPut_('ho3|25377|" + thisMon + "', " + JSON.stringify(Object.assign({}, k, { ms: Date.now() - 300000 })) + ", 600)");
      n = jn();
      const g5 = call('getHandover', [thisMon, false, '김성휘', ''], own);
      ok('X getHandover(false) serves the kept list (5 min old) without BGF', g5.ok && g5.r.list.length === 4 && jn() === n && g5.r.ms === ho3('25377').ms, [n, jn()]);
      // liveImport_ ends with it; a handover failure never changes liveImport_'s result
      cacheDrop('ho3'); n = jn();
      const li = exec("useStore_('25377'), liveImport_()");
      ok('X liveImport_ keeps the 인수인계 list current too', !li.error && jn() >= n + 1 && ho3('25377') && ho3('25377').list.length === 4, [li, n, jn()]);
      cacheDrop('ho3');
      exec("var HO_SAVED_ = CHAINS.CU.handover; CHAINS.CU.handover = function () { throw new Error('BGF down'); }");
      const lf = exec("useStore_('25377'), liveImport_()"), pf = exec("useStore_('25377'), hoRefresh_()");
      exec("CHAINS.CU.handover = HO_SAVED_");
      ok('X ... a failing 인수인계 read: liveImport_ still OK (no error, LIVE_ERR empty), hoRefresh_ returns false and throws nothing', !lf.error && pf === false && !exec("pget_('LIVE_ERR')"), [lf, pf]);
      // liveTick: every store that imports gets its list refreshed (idle stores too)
      const ids = exec("importStores_().map(function (s) { return s.id; })");
      ids.forEach(id => exec("CacheService.getScriptCache().remove('ho3|" + id + "|" + thisMon + "')"));
      exec("liveTick({ triggerUid: 'id-liveTick' })");
      ok('X liveTick refreshes every importing store (' + ids.join(', ') + ')', ids.length >= 1 && ids.every(id => ho3(id) && ho3(id).store === id), ids);
    }
    ok('X hoMerge_: older receipts kept, the new answer wins a duplicate', exec(`(function () {
      var m = hoMerge_([{ d: '2026-12-01', pos: '01', no: '1', v: 'old' }, { d: '2026-12-05', pos: '01', no: '2', v: 'old' }], [{ d: '2026-12-05', pos: '01', no: '2', v: 'new' }, { d: '2026-12-06', pos: '01', no: '3', v: 'new' }], '20261204');
      return m.map(function (h) { return h.no + h.v; }).join() === '1old,2new,3new' && hoDay_('20261201', -2) === '20261129' && hoDay_('20260301', -1) === '20260228';
    })()`));
    BGF.jnl['25377'] = saved;
    cacheDrop('ho3'); cacheDrop('hr1');
  }
  // 내가 했어요: every name marks its receipts; the count is what nobody marked; every name sees every amount
  h = call('getHandover', [thisMon, false, '김성휘', ''], own);
  ok('X nobody marked yet: todo = every receipt, by empty, all', h.ok && h.r.todo === 3 && h.r.all === true && h.r.list.every(x => x.by === '' && !x.hide), h.r);
  let wk = call('getHandover', [thisMon, false, '이직원', ''], stf);
  ok('X a 직원 sees every amount of every receipt, none marked', wk.ok && wk.r.all === false && wk.r.todo === 3 && wk.r.list.length === 3 && wk.r.list.every(x => !x.hide && typeof x.diff === 'number' && typeof x.cash === 'number' && typeof x.stock === 'number' && x.bills.length > 0), wk);
  const k0 = today + '|01|8426';
  wk = call('setHandoverBy', [thisMon, k0, '이직원', true, '이직원', ''], stf);
  const mine = wk.ok ? wk.r.list.find(x => x.no === '8426') : null;
  ok('X 이직원 marks 07:06: by, todo 2, every receipt still with its amounts', wk.ok && wk.r.todo === 2 && mine && mine.by === '이직원' && mine.diff === 50 && wk.r.list.every(x => !x.hide && x.cash !== null), wk);
  ok('X ... kept in the 인수인계 sheet', exec("handoverClaims_()['" + k0 + "'].full") === '이직원');
  h = call('getHandover', [thisMon, false, '김성휘', ''], own);
  ok('X ... the 관리자 view shows who marked it', h.ok && h.r.todo === 2 && h.r.list.find(x => x.no === '8426').by === '이직원', h.r);
  const tw = call('setHandoverBy', [thisMon, k0, '김성휘', true, '김성휘', 'old-token'], stf);
  ok('X someone else cannot mark a receipt already marked (or without their password)', !tw.ok, tw);
  const un = call('setHandoverBy', [thisMon, k0, '이직원', false, '이직원', ''], stf);
  ok('X 이직원 takes it back: todo 3', un.ok && un.r.todo === 3 && un.r.list.every(x => !x.by), un);
  call('setHandoverBy', [thisMon, k0, '이직원', true, '이직원', ''], stf);
  const ou = call('setHandoverBy', [thisMon, k0, '김성휘', false, '김성휘', ''], own);
  ok("X the owner account takes back anyone else's mark", ou.ok && ou.r.todo === 3, ou);
  ok('X a bad receipt key is refused', !call('setHandoverBy', [thisMon, 'x|1|2', '이직원', true, '이직원', ''], stf).ok);
  const bad = call('getHandover', [thisMon, false, '김성휘', 'old-token'], stf), none = call('getHandover', [thisMon, false, '', ''], stf);
  ok('X a 관리자 name without its password, and no name, are refused', !bad.ok && /이름을 고르면/.test(bad.err) && !none.ok, [bad, none]);
  ok('X no key: refused', call('getHandover', [thisMon, false, '김성휘', ''], undefined).ok === false);
  ok('X listed for the page and answered while frozen', exec("Object.prototype.hasOwnProperty.call(apiFns_(), 'getHandover') && VM_READ_FNS_.indexOf('getHandover') >= 0"));
  // 인수인계 메모: any name writes notes on a receipt, each with an optional 정정 과부족; the newest 정정 is the receipt's fix
  const note = (who, id, text, fix, dev, token) => call('setHandoverNote', [thisMon, k0, id, who, text, fix, who, token || ''], dev);
  const rc = r => (r && r.ok ? r.r.list.find(x => x.no === '8426') : null) || {};
  ok('X no notes yet: a receipt carries no notes and no fix', h.ok && h.r.list.every(x => x.notes === undefined && x.fix === undefined), h.r);
  let nr = note('이직원', '', '  5만원권 1장을   빼고 셌어요  ', '0', stf);
  let x0 = rc(nr);
  ok('X 이직원 writes a note with 정정 0: by, time, text (spaces folded), fix 0; BGF diff kept', nr.ok && x0.notes && x0.notes.length === 1 && x0.notes[0].by === '이직원' &&
    x0.notes[0].text === '5만원권 1장을 빼고 셌어요' && x0.notes[0].fix === 0 && x0.fix === 0 && x0.diff === 50 && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(x0.notes[0].at) && !!x0.notes[0].id, nr);
  ok('X ... kept in the 인수인계 메모 sheet; other receipts untouched', exec("handoverNotes_()['" + k0 + "'].length") === 1 && nr.r.list.filter(x => x.notes).length === 1);
  const id1 = x0.notes ? x0.notes[0].id : '';
  ok('X an empty note, a bad 정정 and a bad receipt key are refused', !note('이직원', '', ' ', '', stf).ok && !note('이직원', '', 'x', '1.5', stf).ok && !note('이직원', '', 'x', 'abc', stf).ok &&
    !call('setHandoverNote', [thisMon, 'x|1|2', '', '이직원', 'x', '', '이직원', ''], stf).ok);
  nr = note('김성휘', '', '=SUM(A1) 확인함', '', own);
  x0 = rc(nr);
  ok('X a second note (text only, a leading = dropped) keeps the fix of the first', nr.ok && x0.notes.length === 2 && x0.notes[1].text === 'SUM(A1) 확인함' && x0.notes[1].fix === null && x0.fix === 0, x0);
  nr = note('김성휘', '', '-3,000 다시 셈', '−3,000', own);
  x0 = rc(nr);
  ok("X the newest 정정 wins ('−3,000' read as -3000; a leading - kept as −)", nr.ok && x0.notes.length === 3 && x0.fix === -3000 && x0.notes[2].text === '−3,000 다시 셈', x0);
  const id3 = x0.notes ? x0.notes[2].id : '';
  const other = note('이직원', id3, '내가 고침', '', stf);
  ok("X a 직원 cannot change or delete someone else's note", !other.ok && /님이 쓴 메모/.test(other.err) && !note('이직원', id3, '', '', stf).ok, other);
  nr = note('이직원', id1, '다시 세니 맞아요', '', stf);
  x0 = rc(nr);
  ok('X 이직원 changes their own note: new text, no 정정 any more -> fix from the newest left', nr.ok && x0.notes.length === 3 && x0.fix === -3000 &&
    x0.notes.some(n => n.id === id1 && n.text === '다시 세니 맞아요' && n.fix === null), x0);
  nr = note('이직원', id1, '', '', stf);
  x0 = rc(nr);
  ok('X ... and deletes it', nr.ok && x0.notes.length === 2 && !x0.notes.some(n => n.id === id1), x0);
  ok("X the owner's account cannot change another's note", !note('김성휘', id1, 'x', '', own).ok);
  note('이직원', '', '이직원 메모', '', stf);
  const idS = (rc(call('getHandover', [thisMon, false, '김성휘', ''], own)).notes || []).find(n => n.by === '이직원').id;
  ok("X the owner's account deletes anyone's note", note('김성휘', idS, '', '', own).ok && rc(call('getHandover', [thisMon, false, '김성휘', ''], own)).notes.length === 2);
  ok('X a note without the name\'s password is refused', !note('김성휘', '', 'x', '', stf, 'old-token').ok);
  ok('X a missing note id is refused', !note('이직원', 'nope', 'x', '', stf).ok);
  ok('X setHandoverNote is listed for the page, not answered while frozen', exec("Object.prototype.hasOwnProperty.call(apiFns_(), 'setHandoverNote') && VM_READ_FNS_.indexOf('setHandoverNote') < 0"));
  exec("GRADES = {}");
}

// ----- Y. GS25 울산신정중앙점: on for 근무 일지 only (no 전산): its writes stay in its sheets, nothing asks BGF for it -----
{
  props.ACCESS_OFF = '1';
  exec('GRADES = {}');
  const G = 'gs-sinjeong', gs = (fn, args) => exec(`api(${JSON.stringify(G)}, ${JSON.stringify(fn)}, ${JSON.stringify(args)})`);
  const d = day(1), m = d.slice(0, 7);
  const rest = () => JSON.stringify(sheets.filter(x => !x.name.startsWith('신정중앙점 ')).map(x => [x.name, x.data]));
  const b = gs('getBoot', ['', '']);
  ok('Y gs boot: no 전산 (adapter), pos false; the CU stores pos true', b.init.store === G && b.init.live.wait === 'adapter' && b.month.rows.length === 0 &&
    b.init.stores.map(x => x.id + ':' + x.pos).join(' ') === '25377:true 31949:true gs-sinjeong:false' && !b.init.stores[2].jeo && !b.init.stores[2].ho, b.init);
  const before = rest();
  gs('addMember', ['신정직원']);
  const tok = gs('setPassword', ['신정직원', '', '1234']).token;
  const saved = gs('saveShift', ['', d, '신정직원', '09:00', '15:00', '', m, tok]);
  const key = saved.shifts.find(x => x[3] === '신정직원')[1];
  const edited = gs('saveShift', [key, d, '신정직원', '09:00', '14:00', '메모', m, tok]);
  ok('Y gs: member, password, shift and its edit are in the 신정중앙점 sheets', doc.getSheetByName('신정중앙점 직원').data.some(x => x[0] === '신정직원' && x[3]) &&
    edited.shifts.length === 1 && edited.shifts[0][5] === '14:00', edited.shifts);
  const cu = exec("api('25377', 'getMonth', ['" + m + "', '', true])");
  const oth = cu.others.find(o => o.id === G);
  ok('Y gs hours reach a CU store (근무 시간 of every store)', !!oth && oth.short === '신정중앙점' && oth.shifts.length === 1 && oth.shifts[0][1] === '신정직원' && oth.eat.rows.length === 0, oth);
  gs('deleteShift', [key, '신정직원', m, tok]);
  ok('Y gs: delete works; the CU sheets are as before every gs write', doc.getSheetByName('신정중앙점 출근일지').getLastRow() === 1 && rest() === before);

  log.fetch.length = 0; props.LIVE_AT = '0'; props['LIVE_AT_31949'] = '0';
  const live = gs('refreshNow', []);
  ok('Y gs refreshNow: no BGF call', live.wait === 'adapter' && log.fetch.length === 0 && !exec("importStores_().some(function (s) { return s.id === 'gs-sinjeong'; })"), [live, log.fetch.length]);
  const ho = gs('getHandover', [m, false, '신정직원', tok]);
  ok('Y gs 인수인계: adapter, no BGF call', ho.wait === 'adapter' && log.fetch.length === 0, ho);
  // no CU passwords: whatever still asked BGF would be asking for gs
  const pws = [props.BGF_PW, props.BGF_PW_31949], mails = log.mail.length;
  delete props.BGF_PW; delete props.BGF_PW_31949;
  log.triggers.push('liveTick', 'nightly');
  let err = '';
  try { exec("liveTick({ triggerUid: 'id-liveTick' })"); exec("nightly({ triggerUid: 'id-nightly' })"); exec('closeAll_()'); } catch (e) { err = e.message; }
  ok('Y nightly / liveTick / closeAll_ over an empty gs store: no BGF call, no error, no mail', !err && log.fetch.length === 0 && log.mail.length === mails, [err, log.fetch.length]);
  [props.BGF_PW, props.BGF_PW_31949] = pws;
  const rows = gs('getMonth', [m, '', true]);
  let tagErr = ''; try { gs('setTag', [2, 'none', '폐기', '신정직원', m, '', '신정직원', tok]); } catch (e) { tagErr = e.message; }
  ok('Y gs 폐기 / 취식 with no items: empty list; tagging a line that is not there is refused, nothing written', rows.rows.length === 0 && rows.cancels.length === 0 && !!tagErr &&
    doc.getSheetByName('신정중앙점 폐기목록').getLastRow() === 1, [rows.rows, tagErr]);
}

// ----- Z. 지분: a tab for the two partners only (property SHARE of the store; made-up names and amounts here) -----
{
  const accOff = props.ACCESS_OFF; delete props.ACCESS_OFF;
  const G = 'gs-sinjeong', A = '박하나', B = '최두리', at = day(20);
  exec("GRADES = { '" + B + "': '관리자', '다른관리자': '관리자' }");
  const own = exec("accDev_('o@x')"), stf = exec("accDev_('staff@gmail.com')"), SHN = '신정중앙점 지분 이체';
  const call = (fn, args, dev, store) => post({ fn, args, store: store || G, dev });
  [A, B, '다른관리자', '구직원'].forEach(x => call('addMember', [x], own));
  const setPw = (nm, old, pw) => call('setPassword', [nm, old, pw], stf).r.token;
  const tA = setPw(A, '', 'a-1234'), tC = setPw('다른관리자', call('login', ['다른관리자', '0000'], stf).r.token, 'c-1234');
  const t0 = call('login', [B, '0000'], stf).r.token;
  ok('Z no SHARE property: no 지분 for anyone, the owner included', !('share' in call('getInit', [A, tA], own).r) && call('getShare', [A, tA], stf).r === null && !call('setShare', [A, tA, { id: 'aaaaaaaa1', add: true, date: at, amt: 1 }], stf).ok);
  props['SHARE_' + G] = JSON.stringify({ from: A, to: B, at, base: { from: 3000, to: 10000 } });
  let g = call('getInit', [A, tA], stf);
  ok('Z the payer: getInit brings the 지분', g.ok && g.r.share && g.r.share.me === A && g.r.share.from === A && g.r.share.to === B && g.r.share.at === at && g.r.share.base.from === 3000 && g.r.share.base.to === 10000 && g.r.share.paid === 0 && !g.r.share.list.length, g);
  ok('Z another 관리자, a 직원 and no name: nothing about it (getInit, getBoot, getShare)', [['다른관리자', tC], ['구직원', ''], ['', '']].every(a => {
    const i = call('getInit', a, stf), b = call('getBoot', a, stf), s = call('getShare', a, stf);
    return i.ok && !('share' in i.r) && b.ok && !/지분|"share"/.test(JSON.stringify(b.r)) && s.ok && s.r === null;
  }));
  ok('Z they cannot write either', [['다른관리자', tC], ['구직원', ''], ['', '']].every(a => /두 분만/.test(call('setShare', a.concat([{ id: 'aaaaaaaa1', add: true, date: at, amt: 1 }]), stf).err)));
  ok("Z a partner's name without its password: refused, and getInit still answers without it", !call('getShare', [A, 'old'], stf).ok && !call('setShare', [A, '', { id: 'aaaaaaaa1', add: true, date: at, amt: 1 }], stf).ok &&
    (g = call('getInit', [A, 'old'], stf)).ok && !g.r.meOk && !('share' in g.r));
  g = call('getShare', [B, t0], stf);
  ok('Z the receiver still on the default password: told to set one, no amounts, no writing', g.ok && JSON.stringify(g.r) === '{"pw":true}' && /비밀번호를 만들어/.test(call('setShare', [B, t0, { id: 'aaaaaaaa1', add: true, date: at, amt: 1 }], stf).err), g);
  const tB = setPw(B, t0, 'b-1234');
  ok('Z ... and sees it after that', call('getShare', [B, tB], stf).r.me === B);
  ok('Z a device without access gets nothing', !call('getShare', [A, tA], 'nope').ok);
  ok("Z a partner's name that is not on this store's list: the page still opens", (g = call('getInit', ['없는사람', ''], stf)).ok && (props['SHARE_' + G] = props['SHARE_' + G].replace(A, '없는사람')) && (g = call('getInit', ['없는사람', ''], stf)).ok && !('share' in g.r) &&
    !!(props['SHARE_' + G] = props['SHARE_' + G].replace('없는사람', A)), g);
  ok('Z the other stores have no 지분 tab', ['25377', '31949'].every(s => { const i = call('getInit', [A, tA], own, s); return i.ok && !('share' in i.r); }));

  const add = (nm, tk, id, date, amt, memo, dev) => call('setShare', [nm, tk, { id, add: true, date, amt, memo: memo || '' }], dev || stf);
  ok('Z no sheet before the first entry', !doc.getSheetByName(SHN));
  g = add(A, tA, 'aaaaaaaa1', day(3), '2,000', '첫 달');
  ok('Z a transfer: paid, one row in the 지분 이체 sheet of this store', g.ok && g.r.paid === 2000 && g.r.list.length === 1 && g.r.list[0].date === day(3) && g.r.list[0].amt === 2000 && g.r.list[0].memo === '첫 달' && g.r.list[0].by === A && !g.r.list[0].ed &&
    doc.getSheetByName(SHN).data.length === 2 && doc.getSheetByName(SHN).data[1][6] === '추가', g);
  g = add(A, tA, 'aaaaaaaa1', day(3), 2000, '첫 달');
  ok('Z the same save sent again: still one transfer, nothing written', g.ok && g.r.paid === 2000 && g.r.list.length === 1 && doc.getSheetByName(SHN).data.length === 2, g);
  g = add(B, tB, 'bbbbbbbb1', day(10), 1000);
  ok('Z the receiver writes one too; the list is by transfer date', g.ok && g.r.paid === 3000 && g.r.list.map(x => x.id).join() === 'bbbbbbbb1,aaaaaaaa1' && g.r.list[0].by === B, g);
  const rows0 = () => doc.getSheetByName(SHN).data.length;
  let n0 = rows0();
  ok('Z refused: no date, a day that does not exist, tomorrow, before the start', ['', '2026-02-30', day(-1), day(21), 'x'].every((d, i) => !add(A, tA, 'cccccccc' + i, d, 10).ok));
  ok('Z refused: 0, minus, part of a won, words, nothing, too much', ['0', -5, 1.5, 'abc', '', null, 7001, 'Infinity'].every((v, i) => !add(A, tA, 'dddddddd' + i, day(1), v).ok) && /7,000원보다 많아요/.test(add(A, tA, 'dddddddd9', day(1), 7001).err));
  ok('Z refused: a bad id, changing one that is not there', !add(A, tA, 'x', day(1), 10).ok && !add(A, tA, '__proto__', day(1), 10).ok && !call('setShare', [A, tA, { id: 'eeeeeeee1', date: day(1), amt: 10 }], stf).ok && !call('setShare', [A, tA, { id: 'eeeeeeee1', del: true }], stf).ok);
  ok("Z one partner cannot change or delete the other's entry", /님만 고칠 수/.test(call('setShare', [B, tB, { id: 'aaaaaaaa1', date: day(3), amt: 1 }], stf).err) && !call('setShare', [B, tB, { id: 'aaaaaaaa1', del: true }], stf).ok && rows0() === n0);
  g = call('setShare', [A, tA, { id: 'aaaaaaaa1', date: day(2), amt: 2500, memo: '=SUM(A1)' }], stf);
  ok('Z the writer changes it: new values, marked as changed, the first row stays in the sheet', g.ok && g.r.paid === 3500 && g.r.list[1].amt === 2500 && g.r.list[1].date === day(2) && g.r.list[1].memo === 'SUM(A1)' && !!g.r.list[1].ed && rows0() === n0 + 1 &&
    doc.getSheetByName(SHN).data[1][2] === '2000', g);
  g = call('setShare', [B, tB, { id: 'bbbbbbbb1', del: true }], stf);
  ok('Z the writer deletes: gone from the list and the sum, kept in the sheet; a second delete does nothing', g.ok && g.r.paid === 2500 && g.r.list.length === 1 && rows0() === n0 + 2 && call('setShare', [B, tB, { id: 'bbbbbbbb1', del: true }], stf).ok && rows0() === n0 + 2, g);
  ok('Z a deleted one does not come back', !add(B, tB, 'bbbbbbbb1', day(5), 1000).ok);
  // the owner's Google account: always the payer, whichever name the phone has picked
  g = add('구직원', '', 'ffffffff1', day(1), 7500, '', own);
  ok("Z the owner's account writes as the payer; what is left can be paid to the last won", g.ok && g.r.me === A && g.r.paid === 10000 && g.r.list[1].by === A, g);
  ok('Z paid off: nothing more fits', /남은 금액 0원/.test(add(A, tA, 'ffffffff2', day(1), 1).err));
  props.OWNER_VIEW = 'name';
  ok("Z 이름 기준으로 보기: the owner's phone has the tab only under one of the two names", !('share' in call('getInit', ['구직원', ''], own).r) && !!call('getInit', [A, ''], own).r.share);
  delete props.OWNER_VIEW;
  const before = props['SHARE_' + G];
  ok('Z a broken SHARE property: no tab, no error', ['{', '{}', '[]', JSON.stringify({ from: A, to: A, at, base: { from: 1, to: 1 } }), JSON.stringify({ from: A, to: B, at: '2026-13-01', base: { from: 1, to: 1 } }), JSON.stringify({ from: A, to: B, at })]
    .every(v => { props['SHARE_' + G] = v; const i = call('getInit', [A, tA], stf); return i.ok && !('share' in i.r); }));
  props['SHARE_' + G] = before;
  ok('Z getShare is a read (answered while frozen), setShare is not', exec("VM_READ_FNS_.indexOf('getShare') >= 0 && VM_READ_FNS_.indexOf('setShare') < 0"));
  // a transfer counts in the shares from the 1st of the next month, Seoul time (the clock is set by hand here)
  ok('Z the day it counts from: the 1st of the next month, over a year end and in February', ['2026-12-25', '2026-12-31', '2027-01-01', '2027-01-31', '2028-02-29'].map(x => exec("shareOn_('" + x + "')")).join() === '2027-01-01,2027-01-01,2027-02-01,2027-02-01,2028-03-01');
  const clock = iso => exec('var RealDate_ = RealDate_ || Date; Date = class extends RealDate_ { constructor(...a) { super(...(a.length ? a : [' + Date.parse(iso) + '])); } static now() { return ' + Date.parse(iso) + '; } }');
  doc.getSheetByName(SHN).data.length = 1;
  props['SHARE_' + G] = JSON.stringify({ from: A, to: B, at: '2026-12-24', base: { from: 3000, to: 10000 } });
  clock('2026-12-31T23:59:00+09:00');
  add(A, tA, 'gggggggg1', '2026-12-25', 2000);
  g = add(A, tA, 'gggggggg2', '2026-12-31', 500);
  ok('Z the last minute of the month: sent, not in the shares yet, its own date kept', g.ok && g.r.paid === 2500 && g.r.counted === 0 && g.r.next === '2027-01-01' && g.r.list.map(x => x.date + '>' + x.on).join() === '2026-12-25>2027-01-01,2026-12-31>2027-01-01', g);
  ok('Z what is left to send went down at once all the same', /남은 금액 7,500원보다/.test(add(A, tA, 'gggggggg3', '2026-12-31', 7501).err));
  clock('2027-01-01T00:00:00+09:00');
  g = call('getInit', [A, tA], stf);
  ok('Z midnight of the 1st: both count, nobody has to do anything', g.ok && g.r.share.paid === 2500 && g.r.share.counted === 2500 && g.r.share.next === '2027-02-01', g.r && g.r.share);
  g = add(A, tA, 'gggggggg4', '2027-01-01', 7000);
  ok('Z a transfer on the 1st itself waits for the next month', g.ok && g.r.paid === 9500 && g.r.counted === 2500 && g.r.list[2].on === '2027-02-01', g);
  g = add(A, tA, 'gggggggg5', '2026-12-30', 500);
  ok('Z one written down late, dated last month, counts at once; all sent but not all counted', g.ok && g.r.paid === 10000 && g.r.counted === 3000, g);
  clock('2027-02-01T00:00:00+09:00');
  g = call('getShare', [B, tB], stf);
  ok("Z a month later the receiver's share is 0", g.ok && g.r.counted === 10000 && g.r.paid === 10000, g);
  exec('Date = RealDate_');
  delete props['SHARE_' + G];
  exec('GRADES = {}');
  if (accOff !== undefined) props.ACCESS_OFF = accOff;
}

// ----- AA. 비번: a stretch the store was closed; no one's 근무 -----
{
  const accOff = props.ACCESS_OFF;
  props.ACCESS_OFF = '1';
  const A = '비번하나', B = '비번두리', st = '25377', offMon = '2026-06';
  // fixed past days inside one month: days counted back from today can fall outside that month's answer
  const d1 = '2026-06-17', d2 = '2026-06-16', d3 = '2026-06-15';
  const call = (fn, args, store) => exec('api(' + JSON.stringify(store || st) + ', ' + JSON.stringify(fn) + ', ' + JSON.stringify(args) + ')');
  const off = (parts, on, who, tok, store) => call('setOff', [parts, on, who, offMon, tok], store);
  const refused = (fn, re) => { try { fn(); } catch (e) { return re.test(e.message); } return false; };
  const month = store => exec(`getMonthFresh_ = 0; api(${JSON.stringify(store || st)}, 'getMonth', [${JSON.stringify(offMon)}, '', true])`);
  const offRows = () => (doc.getSheetByName('비번') ? doc.getSheetByName('비번').data.slice(1).filter(r => r[0]) : []);
  const flat = () => offRows().map(r => r.slice(0, 4).join(' ')).sort().join(' / ');
  call('addMember', [A]); call('addMember', [B]);
  const tA = call('setPassword', [A, '', 'off-test']).token, tB = call('setPassword', [B, '', 'off-test']).token;
  const shiftSheet = doc.getSheetByName('출근일지'), keep = shiftSheet.data.slice();
  shiftSheet.data.length = 1;
  ok('AA reading a month makes no 비번 sheet, offs = []', Array.isArray(month().offs) && month().offs.length === 0 && !doc.getSheetByName('비번'));
  call('saveShift', ['', d2, A, '08:00', '13:00', '', offMon, tA]);
  const other = month('31949').version;
  const before = month();
  let r = off([[d2, '13:00', '18:00']], true, B, tB);
  ok('AA set: the row shows who marked it', r.offs.length === 1 && r.offs[0].join() === [d2, '13:00', '18:00', B].join() && r.version !== before.version, r.offs);
  ok('AA other store does not see it', month('31949').offs.length === 0);
  ok('AA 비번 changes no shift, usual shift or other store data', JSON.stringify([r.shifts, r.usual, r.usualEnd, r.others]) === JSON.stringify([before.shifts, before.usual, before.usualEnd, before.others]));
  let v = month().version;
  off([[d2, '13:00', '18:00']], true, A, tA);
  off([[d2, '14:00', '15:00']], true, A, tA);
  ok('AA set twice / inside: no change, first name kept, version stays', flat() === [d2, '13:00', '18:00', B].join(' ') && month().version === v, flat());
  off([[d2, '17:00', '20:00']], true, A, tA);
  ok('AA overlapping stretches join', flat() === [d2, '13:00', '20:00', A].join(' '), flat());
  off([[d2, '20:00', '24:00']], true, B, tB);
  ok('AA one that only meets it stays its own row', offRows().length === 2, flat());
  off([[d2, '15:00', '16:00']], false, B, tB);
  ok('AA undo a middle part: both sides stay with their name', flat() === [[d2, '13:00', '15:00', A].join(' '), [d2, '16:00', '20:00', A].join(' '), [d2, '20:00', '24:00', B].join(' ')].join(' / '), flat());
  v = month().version;
  off([[d2, '15:00', '16:00']], false, B, tB);
  ok('AA undo of nothing: version stays', month().version === v);
  off([[d2, '13:00', '24:00']], false, B, tB);
  ok('AA undo all', offRows().length === 0, flat());
  ok('AA a time with 근무 is refused', refused(() => off([[d2, '12:00', '14:00']], true, A, tA), /근무 기록이 있어요/) && offRows().length === 0);
  off([[d3, '22:00', '24:00'], [d2, '00:00', '08:00']], true, A, tA);
  ok('AA a night over midnight is two rows', offRows().length === 2, flat());
  ok('AA one refused part refuses both', refused(() => off([[d3, '00:00', '02:00'], [d2, '09:00', '10:00']], true, A, tA), /근무 기록이 있어요/) && offRows().length === 2, flat());
  ok('AA today and bad input refused', [[[day(0), '00:00', '01:00']], [[d1, '10:00', '10:00']], [[d1, '12:00', '10:00']], [[d1, '24:00', '24:00']], [['2026-02-30', '01:00', '02:00']], [], [[d1, '01:00', '02:00'], [d1, '03:00', '04:00'], [d1, '05:00', '06:00']]]
    .every(p => refused(() => off(p, true, A, tA), /비번/)) && offRows().length === 2, flat());
  ok('AA no password, no 비번', refused(() => off([[d1, '01:00', '02:00']], true, A, ''), /비밀번호/) && offRows().length === 2);
  // a 퇴근 left empty long ago has no known end, so its time counts as empty (the page's red row)
  shiftSheet.appendRow(['aaold', d3, A, '03:00', '', '', '', '', d3.slice(0, 7)]);
  off([[d3, '03:00', '05:00']], true, B, tB);
  ok('AA a forgotten 퇴근 does not block it', offRows().length === 3, flat());
  off([[d3, '03:00', '05:00']], false, B, tB);
  shiftSheet.data = shiftSheet.data.filter(x => x[0] !== 'aaold');
  // a shift entered over 비번 later: saved, and hours / usual come only from shifts
  r = call('saveShift', ['', d2, B, '00:00', '06:00', '', offMon, tB]);
  ok('AA a shift can be entered over 비번', r.shifts.some(s => s[3] === B && s[4] === '00:00') && r.offs.length === 2, r.offs);
  off([[d1, '00:00', '08:00']], true, B, tB);
  call('saveShift', ['', d1, A, '03:00', '05:00', '', offMon, tA]);
  off([[d1, '05:00', '08:00']], false, A, tA);   // the page takes back the part it shows on one side of the shift
  ok('AA split by a shift: undoing one side keeps the other with its name', flat().includes([d1, '00:00', '05:00', B].join(' ')), flat());
  off([[d1, '00:00', '05:00']], false, A, tA);
  off([[d2, '00:00', '08:00']], false, A, tA);
  ok('AA ...and the 비번 under it can still be taken back', flat() === [d3, '22:00', '24:00', A].join(' '), flat());
  const good = month().offs.length, offSh = doc.getSheetByName('비번');
  [['2026-02-30', '01:00', '02:00'], [d1, '25:00', '26:00'], [d1, '01:00', '24:30'], [d1, '02:00', '01:00']].forEach(x => offSh.appendRow([...x, A, '']));
  ok('AA broken hand-edited rows are not read', month().offs.length === good, month().offs);
  offSh.data.length -= 4;
  const v2 = month().version;
  exec("onEdit({ range: { getSheet: function () { return { getName: function () { return '비번'; } }; } } })");
  ok('AA a hand edit of the 비번 sheet moves the version', month().version !== v2);
  call('addMember', [A], '31949');
  off([[d3, '10:00', '11:00']], true, A, tA, '31949');
  ok('AA the other store has its own sheet', !!doc.getSheetByName('두왕점 비번') && month('31949').offs.length === 1 && month().offs.length === 1);
  shiftSheet.data = keep;
  if (accOff !== undefined) props.ACCESS_OFF = accOff; else delete props.ACCESS_OFF;
}

// ----- BB. 사진첩: one gallery per store; the server keeps only the list (the image files are the VM host's) -----
{
  const accOff = props.ACCESS_OFF;
  props.ACCESS_OFF = '1';
  const KEY = 'ab'.repeat(32), A = '25377', B = '31949';
  exec("CHWISIK_VM = { execUrl: 'https://vm.test/exec', apiUrl: 'https://vm.test/api', photoKey: '" + KEY + "' }");
  exec("GRADES = { '사진관리': '관리자' }");
  const crypto = require('crypto');
  const web = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const addSig = (store, m) => web(crypto.createHmac('sha256', KEY).update(['add', store, m.id, m.w, m.h, m.n, m.x].join('|')).digest());
  const post = body => JSON.parse(exec('doPost({ postData: { contents: ' + JSON.stringify(JSON.stringify(body)) + ' } })').text);
  const call = (fn, args, store, dev) => post({ fn, args, store: store || A, dev });
  const id = c => c.repeat(32);
  const meta = (c, t) => ({ id: id(c), t: t || '', w: 800, h: 600, n: 1234, x: 'jpg' });
  const add = (m, who, tok, store, sig) => call('addPhoto', [m, sig === undefined ? addSig(store || A, m) : sig, who, tok], store);
  const list = (who, tok, store, dev) => call('getPhotos', [who || '', tok || ''], store, dev);
  const titles = o => o.r.list.map(p => p.t).join();
  const sheetOf = n => doc.getSheetByName(n);
  const rows = n => (sheetOf(n) ? sheetOf(n).data.slice(1).filter(r => r[0]) : []);
  const names = ['사진하나', '사진두리', '사진관리'];
  names.forEach(n => { call('addMember', [n], A); call('addMember', [n], B); });
  const [U, O, M] = names;
  const tokenOf = (n, old) => { const o = call('setPassword', [n, old, 'pic-test']); if (!o.ok) console.log('BB setPassword', n, o.err); return (o.r || {}).token; };
  const tU = tokenOf(U, ''), tO = tokenOf(O, ''), tM = call('login', [M, '0000']).r.token;   // 관리자 names start with the default password

  let r = list(U, tU);
  ok('BB a fresh gallery is empty, names the host, and reading makes no sheet', r.ok && r.r.base === 'https://vm.test' && r.r.list.length === 0 && !sheetOf('갤러리') && !sheetOf('두왕점 갤러리'), r);
  ok('BB getPhotos is a read (answered while frozen); the writes are not', exec("VM_READ_FNS_.indexOf('getPhotos') >= 0 && ['setPhotoTitle','deletePhoto','addPhoto'].every(function (f) { return VM_READ_FNS_.indexOf(f) < 0 && Object.prototype.hasOwnProperty.call(apiFns_(), f); }) && Object.prototype.hasOwnProperty.call(apiFns_(), 'getPhotos')"));

  r = add(meta('a', '튀김 시간'), U, tU, A, 'x'.repeat(43));
  ok('BB a wrong host signature adds nothing', !r.ok && rows('갤러리').length === 0, r);
  r = add(meta('a', '튀김 시간'), U, tU, A, addSig(B, meta('a')));
  ok("BB another store's signature adds nothing here", !r.ok && rows('갤러리').length === 0, r);
  r = add(meta('a', '튀김 시간'), U, 'wrong');
  ok("BB a wrong password can't upload", !r.ok && /비밀번호/.test(r.err) && rows('갤러리').length === 0, r);
  r = add(meta('a', '튀김 시간'), '없는사람', '');
  ok("BB a name that is not on the list can't upload", !r.ok && rows('갤러리').length === 0, r);
  r = add(meta('a', '튀김 시간'), U, tU);
  const p = (r.r || {}).photo || {};
  ok('BB upload: the photo comes back with its uploader, size and a signed query', r.ok && !r.r.dup && p.id === id('a') && p.t === '튀김 시간' && p.by === U && p.w === 800 && p.h === 600 && p.n === 1234 && p.x === 'jpg' && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(p.at) && p.ed === true && /^e=\d+&s=[\w-]{32}$/.test(p.q), r);
  const q = new URLSearchParams(p.q), exp = Number(q.get('e')), left = exp - Date.now();
  ok('BB the view signature is HMAC(get|store|id|exp) and lives 12-24 h on a 12 h step', q.get('s') === web(crypto.createHmac('sha256', KEY).update(['get', A, id('a'), exp].join('|')).digest()).slice(0, 32) && exp % 43200000 === 0 && left > 43200000 - 60000 && left <= 86400000, [p.q, left]);
  ok('BB the answer never holds the key', !JSON.stringify([r, list(U, tU)]).includes(KEY));
  r = add(meta('a', '튀김 시간'), U, tU);
  ok('BB a retried upload is the same photo, not a second one', r.ok && r.r.dup === true && rows('갤러리').length === 1, r);
  add(meta('b', '새 것'), O, tO);
  r = list(U, tU);
  ok('BB newest first; only your own are editable', r.ok && titles(r) === '새 것,튀김 시간' && r.r.list.map(x => x.ed).join() === 'false,true', r);
  ok('BB 관리자 may edit every photo', list(M, tM).r.list.every(x => x.ed), list(M, tM));
  r = list(U, 'wrong');
  ok('BB a wrong password still shows the gallery, nothing editable', r.ok && r.r.list.length === 2 && r.r.list.every(x => !x.ed), r);
  const ownDev = exec("accDev_('o@x')");
  ok("BB the owner's account may edit every photo", list('', '', A, ownDev).r.list.every(x => x.ed));

  // the other store: its own gallery, and ids do not reach across
  r = list(U, tU, B);
  ok('BB the other store sees nothing of ours', r.ok && r.r.list.length === 0, r);
  const before = JSON.stringify(rows('갤러리'));
  ok("BB the other store can't delete or rename our photo by id (not even 관리자)", !call('deletePhoto', [id('a'), true, M, tM], B).ok && !call('setPhotoTitle', [id('a'), '남의 것', M, tM], B).ok && JSON.stringify(rows('갤러리')) === before && rows('두왕점 갤러리').length === 0);
  add(meta('c', '두왕 사진'), U, tU, B);
  ok('BB each store has its own sheet', titles(list(U, tU, B)) === '두왕 사진' && titles(list(U, tU)) === '새 것,튀김 시간' && rows('두왕점 갤러리').length === 1);

  // rename and delete: who uploaded it, or 관리자
  r = call('setPhotoTitle', [id('a'), '바꿈', O, tO]);
  ok("BB another worker can't rename it", !r.ok && titles(list(U, tU)) === '새 것,튀김 시간', r);
  r = call('deletePhoto', [id('a'), true, O, tO]);
  ok("BB another worker can't delete it", !r.ok && list(U, tU).r.list.length === 2, r);
  r = call('setPhotoTitle', [id('a'), '가'.repeat(80), U, tU]);
  ok('BB the uploader renames it; a title is cut at 40 characters or refused', r.ok ? r.r.t.length === 40 : list(U, tU).r.list[1].t === '튀김 시간', r);
  r = call('setPhotoTitle', [id('a'), '=1+1', U, tU]);
  ok('BB a title that looks like a formula loses its leading =, like other free text', r.ok && r.r.t === '1+1', r);
  r = call('deletePhoto', [id('a'), true, U, tU]);
  ok('BB delete: gone from the list, the row is kept for 되돌리기', r.ok && titles(r) === '새 것' && rows('갤러리').length === 2, r);
  r = call('deletePhoto', [id('a'), false, U, tU]);
  ok('BB 되돌리기 brings it back', r.ok && r.r.list.length === 2, r);
  r = call('deletePhoto', [id('a'), true, M, tM]);
  ok('BB 관리자 deletes another one\'s photo', r.ok && titles(r) === '새 것', r);

  // the cap, and the purge of photos deleted over 30 days ago
  const sh = sheetOf('갤러리'), keep = sh.data.map(x => x.slice());
  for (let i = 0; i < 299; i++) sh.appendRow([i.toString(16).padStart(32, '0'), '', U, '2026-01-01 00:00', '1', '1', '1', 'jpg', '', '']);
  r = list(U, tU);
  ok('BB 300 live photos listed', r.ok && r.r.list.length === 300 && r.r.max === 300, r.ok ? r.r.list.length : r);
  r = add(meta('d'), U, tU);
  ok('BB the 301st is refused', !r.ok && !rows('갤러리').some(x => x[0] === id('d')), r);
  r = call('deletePhoto', [id('a'), false, U, tU]);
  ok('BB restoring over the cap is refused', !r.ok && list(U, tU).r.list.length === 300, r.ok ? r.r.list.length : r);
  sh.data = keep;
  const old = rows('갤러리').find(x => x[0] === id('a'));
  old[8] = '2020-01-01 00:00';
  r = add(meta('e'), U, tU);
  ok('BB a photo deleted long ago is purged at the next upload, its id handed to the host', r.ok && JSON.stringify(r.r.purge) === JSON.stringify([id('a')]) && !rows('갤러리').some(x => x[0] === id('a')), r);

  // mid-size copies: the host's files say which picture has one; adding one later needs the host and a name that may change it
  ok('BB a host that takes no mid-size copy says so', list(U, tU).r.mid === false && list(U, tU).r.list.every(x => x.m === false), list(U, tU));
  exec("CHWISIK_VM.midIds = function (s) { return s === '" + A + "' ? ['" + id('b') + "'] : []; }");
  r = list(U, tU);
  ok('BB m marks the pictures the host has a mid-size copy of', r.r.mid === true && r.r.list.filter(x => x.m).map(x => x.id).join() === id('b'), r);
  const midSig = (store, i, n) => web(crypto.createHmac('sha256', KEY).update(['mid', store, i, n].join('|')).digest());
  const midAdd = (i, who, tok, store, sig) => call('midPhoto', [i, 77, sig === undefined ? midSig(store || A, i, 77) : sig, who, tok], store);
  const midRows = JSON.stringify(rows('갤러리'));
  ok('BB a mid-size copy: the uploader and 관리자 may add one', midAdd(id('b'), O, tO).ok && midAdd(id('b'), M, tM).ok);
  ok("BB ...another worker, a wrong password or no host signature may not", !midAdd(id('b'), U, tU).ok && !midAdd(id('b'), O, 'wrong').ok && !midAdd(id('b'), O, tO, A, 'x'.repeat(43)).ok && !midAdd(id('b'), O, tO, A, midSig(B, id('b'), 77)).ok);
  ok('BB ...nor for a picture that is not in this store', !midAdd(id('a'), M, tM).ok && !midAdd(id('b'), M, tM, B).ok);
  ok('BB ...and it writes nothing in the sheet', JSON.stringify(rows('갤러리')) === midRows);

  // PDF: x 'pdf', the page count pg kept in the 형식 column as pdf:N and signed by the host in that form
  const pdfSig = (m, fx) => addSig(A, Object.assign({}, m, { x: fx }));
  const pdfMeta = (c, pg) => Object.assign(meta(c, '교육 자료'), { x: 'pdf' }, pg === undefined ? {} : { pg });
  const bad = rows('갤러리').length;
  for (const [why, m, fx] of [['pg on a photo', Object.assign(meta('7'), { pg: 3 }), 'jpg'], ['pg over 1000', pdfMeta('7', 1001), 'pdf:1001'], ['pg not a whole number', pdfMeta('7', 2.5), 'pdf:2.5'], ['a signature without the page count', pdfMeta('7', 3), 'pdf']]) {
    r = add(m, U, tU, A, pdfSig(m, fx));
    ok('BB pdf refused: ' + why, !r.ok && rows('갤러리').length === bad, r);
  }
  r = add(pdfMeta('7', 3), U, tU, A, pdfSig(pdfMeta('7', 3), 'pdf:3'));
  const pp = (r.r || {}).photo || {};
  ok('BB a pdf is added with its page count', r.ok && pp.x === 'pdf' && pp.pg === 3 && rows('갤러리').find(x => x[0] === id('7'))[7] === 'pdf:3', r);
  r = add(pdfMeta('8'), U, tU, A, pdfSig(pdfMeta('8'), 'pdf'));
  ok('BB a pdf without a page count is still a pdf', r.ok && r.r.photo.x === 'pdf' && !r.r.photo.pg, r);
  const lp = list(U, tU).r.list;
  ok('BB the list reads both back; photos carry no pg', lp.find(x => x.id === id('7')).pg === 3 && lp.find(x => x.id === id('8')).x === 'pdf' && lp.filter(x => x.x === 'jpg').every(x => !('pg' in x)), lp);

  call('setPhotoTitle', [id('7'), '고친 이름', U, tU]);
  r = call('movePhoto', [id('7'), '', U, tU]);
  ok('BB rename and move keep the page count', r.ok && r.r.list[r.r.list.length - 1].pg === 3 && rows('갤러리').find(x => x[0] === id('7'))[7] === 'pdf:3', r);

  // signed out (Google access on): nothing
  delete props.ACCESS_OFF;
  r = list(U, tU);
  ok('BB a phone that is not signed in sees nothing', !r.ok && /^\[접근\]/.test(r.err), r);
  r = call('deletePhoto', [id('b'), true, O, tO]);
  ok("BB ...and can't delete", !r.ok && /^\[접근\]/.test(r.err), r);
  exec("GRADES = {}");
  exec('delete globalThis.CHWISIK_VM');
  if (accOff !== undefined) props.ACCESS_OFF = accOff; else delete props.ACCESS_OFF;
}

// ----- BC. 사진첩 순서: movePhoto moves rows; the sheet's row order (bottom row first) is the order on screen -----
{
  const accOff = props.ACCESS_OFF;
  props.ACCESS_OFF = '1';
  const KEY = 'cd'.repeat(32), A = '25377', B = '31949';
  exec("CHWISIK_VM = { execUrl: 'https://vm.test/exec', apiUrl: 'https://vm.test/api', photoKey: '" + KEY + "' }");
  exec("GRADES = { '순서관리': '관리자' }");
  const crypto = require('crypto');
  const web = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const addSig = (store, m) => web(crypto.createHmac('sha256', KEY).update(['add', store, m.id, m.w, m.h, m.n, m.x].join('|')).digest());
  const call = (fn, args, store, dev) => JSON.parse(exec('doPost({ postData: { contents: ' + JSON.stringify(JSON.stringify({ fn, args, store: store || A, dev })) + ' } })').text);
  const id = c => c.repeat(32);
  const U = '순서하나', M = '순서관리';
  [U, M].forEach(n => { call('addMember', [n], A); call('addMember', [n], B); });
  const tU = call('setPassword', [U, '', 'pic-test']).r.token;
  const add = (c, store) => { const m = { id: id(c), t: c, w: 8, h: 6, n: 9, x: 'jpg' }; return call('addPhoto', [m, addSig(store || A, m), U, tU], store); };
  const list = (who, tok, store, dev) => call('getPhotos', [who || '', tok || ''], store, dev);
  const names = o => o.r.list.map(p => p.t).join('');
  const shown = store => names(list(U, tU, store));
  const move = (c, next, who, tok, store, dev) => call('movePhoto', [id(c), next ? id(next) : '', who === undefined ? U : who, tok === undefined ? tU : tok], store, dev);
  const sheet = n => doc.getSheetByName(n || '갤러리');
  const snap = n => JSON.stringify(sheet(n).data);
  const rowOf = c => JSON.stringify(sheet().data.find(r => r[0] === id(c)));
  ['갤러리', '두왕점 갤러리'].forEach(n => { const sh = sheet(n); if (sh) sh.data.splice(1); });
  'abcde'.split('').forEach(c => add(c));
  ok('BC two photos in 두왕점', add('7', B).ok && add('8', B).ok);
  const bBefore = snap('두왕점 갤러리');

  ok('BC start: newest first', shown() === 'edcba', shown());
  ok('BC movePhoto is a public write, not a frozen-time read', exec("Object.prototype.hasOwnProperty.call(apiFns_(), 'movePhoto') && VM_READ_FNS_.indexOf('movePhoto') < 0"));
  const rows0 = {}; 'abcde'.split('').forEach(c => rows0[c] = rowOf(c));
  let r = move('e', 'b');
  ok('BC move down: first photo to before b', r.ok && names(r) === 'dceba' && shown() === 'dceba', [r, shown()]);
  ok('BC every row is byte-identical after a move, only their order changed', 'abcde'.split('').every(c => rowOf(c) === rows0[c]) && sheet().data.length === 6, sheet().data);
  r = move('a', 'c');
  ok('BC move up: last photo to before c', r.ok && names(r) === 'daceb', names(r));
  r = move('c', 'd');
  ok('BC move to first', r.ok && names(r) === 'cdaeb', names(r));
  r = move('c', '');
  ok('BC move to last', r.ok && names(r) === 'daebc', names(r));
  let before = snap();
  r = move('a', 'e');
  ok('BC already there (before its own neighbour) writes nothing', r.ok && snap() === before, names(r));
  r = move('a', 'a');
  ok('BC before itself writes nothing', r.ok && snap() === before, r);
  r = move('c', '');
  ok('BC already last writes nothing', r.ok && snap() === before, r);
  move('b', 'd');
  before = snap();
  r = move('b', 'd');
  ok('BC a retry of the same move gives the same order', r.ok && snap() === before && names(r) === 'bdaec', names(r));

  call('deletePhoto', [id('a'), true, M, call('login', [M, '0000']).r.token]);
  const tM = call('login', [M, '0000']).r.token;
  r = move('c', 'd');
  ok('BC a move across a deleted photo works', r.ok && names(r) === 'bcde', names(r));
  before = snap();
  r = move('b', 'a');
  ok('BC next is deleted: refused, nothing written', !r.ok && snap() === before, r);
  r = move('a', 'b');
  ok('BC a deleted photo cannot be moved', !r.ok && snap() === before, r);
  r = move('b', 'f');
  ok('BC unknown next: refused, nothing written', !r.ok && snap() === before, r);
  r = move('f', 'b');
  ok('BC unknown id: refused, nothing written', !r.ok && snap() === before, r);
  r = move('b', '7');
  ok("BC the other store's photo as next: refused", !r.ok && snap() === before && snap('두왕점 갤러리') === bBefore, r);
  r = move('7', '');
  ok("BC the other store's photo can't be moved from here", !r.ok && snap() === before && snap('두왕점 갤러리') === bBefore, r);
  r = call('deletePhoto', [id('a'), false, M, tM]);
  const back = names(r);
  ok('BC 되돌리기 brings the deleted photo back between the same neighbours', r.ok && back.length === 5 && back.indexOf('a') > back.indexOf('d') && back.indexOf('a') < back.indexOf('e'), back);
  add('f');
  ok('BC an upload after moves is first', shown() === 'f' + back, shown());

  before = snap();
  r = move('e', 'f', '', '');
  ok('BC no name: refused', !r.ok && snap() === before, r);
  r = move('e', 'f', U, 'wrong');
  ok('BC a wrong password: refused', !r.ok && /비밀번호/.test(r.err) && snap() === before, r);
  r = move('e', 'f', '없는사람', '');
  ok('BC a name not on the list: refused', !r.ok && snap() === before, r);
  ok("BC another worker's photo may be moved by a plain 직원", add('9').ok && move('9', '').ok);
  const ownDev = exec("accDev_('o@x')");
  r = move('9', 'f', '', '', A, ownDev);
  ok("BC the owner's account may move without a name", r.ok && names(r).startsWith('9f'), r);
  ok('BC getPhotos.mv: true with a good password, for 관리자 and the owner', list(U, tU).r.mv === true && list(M, tM).r.mv === true && list('', '', A, ownDev).r.mv === true);
  ok('BC getPhotos.mv: false with no name or a wrong password', list('', '').r.mv === false && list(U, 'wrong').r.mv === false);
  ok("BC the other store's order never moved", snap('두왕점 갤러리') === bBefore && shown(B) === '87', shown(B));
  r = move('8', '', U, tU, B);
  const aBefore = snap();
  ok('BC moving in 두왕점 changes only its own sheet', r.ok && names(move('7', '', U, tU, B)) === '87' && snap() === aBefore, r);

  delete props.ACCESS_OFF;
  before = snap();
  r = move('e', 'f');
  ok('BC a phone that is not signed in cannot move', !r.ok && /^\[접근\]/.test(r.err) && snap() === before, r);
  exec("GRADES = {}");
  exec('delete globalThis.CHWISIK_VM');
  if (accOff !== undefined) props.ACCESS_OFF = accOff; else delete props.ACCESS_OFF;
}

// ----- CC. 자동 퇴근 beside 월별 마감, live store lines for 관리, nights failed in a row -----
{
  const B = '31949', own = exec("accDev_('o@x')");
  const call = (fn, args, dev) => JSON.parse(exec('doPost({ postData: { contents: ' + JSON.stringify(JSON.stringify({ fn, args, store: B, dev })) + ' } })').text);
  const accOff = props.ACCESS_OFF; props.ACCESS_OFF = '1'; exec('GRADES = {}'); exec('delete globalThis.CHWISIK_VM');
  const shB = doc.getSheetByName('두왕점 출근일지'), keepShifts = shB.data.map(x => x.slice());
  const at = h => { const t = new Date(now.getTime() + h * 3600000); return [fmt(t, 'KST', 'yyyy-MM-dd'), fmt(t, 'KST', 'HH') + ':00']; };
  shB.data = [keepShifts[0]];
  call('addMember', ['차은우']); call('addMember', ['차은비']); call('addMember', ['차은서']);
  const itB = doc.getSheetByName('두왕점 폐기목록'), keepItems = itB.data.map(x => x.slice());
  itB.appendRow(['CC-old', '2020-01-31', '2020-01-31 10:00:00', '빵', 'c9', '간편식', 1, 500, 500, 900, 900, 'CC', '', '', '', '', '2020-01', '', '']);
  call('adminReclose', [B, '2020-01'], own);
  call('saveShift', ['', at(-9)[0], '차은우', at(-9)[1], '', '', mon, '']);
  let r = call('saveShift', ['', at(-1)[0], '차은비', at(-1)[1], '', '', '2020-01', '']);
  ok('CC 자동 퇴근 comes as autoClosed', r.ok && Array.isArray(r.r.autoClosed) && r.r.autoClosed.length === 1 && r.r.autoClosed[0][0] === '차은우', r.ok ? r.r.autoClosed : r);
  ok("CC ...and the month's 마감 is still there", r.ok && r.r.closed && !Array.isArray(r.r.closed) && Array.isArray(r.r.closed.rows), r.ok ? r.r.closed : r);
  // a closed shift that began yesterday and runs past now
  shB.appendRow(['cc-night', at(-22)[0], '차은서', at(-22)[1], at(1)[1], '']);
  const gal = doc.getSheetByName('두왕점 갤러리'), keepGal = gal.data.map(x => x.slice());
  const line = () => call('adminInfo', [], own).r.stores.find(x => x.id === B);
  const photos0 = line().photoCount;
  gal.appendRow(['c'.repeat(32), '', '차은비', '2026-01-01 00:00', '1', '1', '1', 'jpg', '', '']);
  gal.appendRow(['d'.repeat(32), '', '차은비', '2026-01-01 00:00', '1', '1', '1', 'jpg', '2026-01-02 00:00', '']);
  let st = line();
  ok('CC 관리: who is at work now, a night from yesterday too', st.workingNow.indexOf('차은비') >= 0 && st.workingNow.indexOf('차은서') >= 0 && st.workingNow.indexOf('차은우') < 0, st.workingNow);
  ok('CC 관리: live photos counted, deleted ones not', st.photoCount === photos0 + 1, [photos0, st.photoCount]);
  const month = day(0).slice(0, 7), rows = call('getMonth', [month, '', true, '']).r.rows;
  ok("CC 관리: 미등록 count = this month's untagged non-저회전 lines", st.todoCount === rows.filter(x => !x[8] && !x[13]).length, [st.todoCount, rows.length]);
  const v = call('getMonth', [mon, '']).r.version;
  exec("onEdit({ range: { getSheet: function () { return { getName: function () { return '두왕점 갤러리'; } }; } } })");
  ok('CC a hand edit of 갤러리 moves the version', call('getMonth', [mon, v]).r !== null);
  ok('CC getPhotos says the cap without the host too', call('getPhotos', ['', '']).r.max === 300);
  gal.data = keepGal; shB.data = keepShifts; itB.data = keepItems;

  // nights failed in a row
  const night = () => { delete cache['bgf_session|' + B]; try { exec("nightly({ triggerUid: 'id-nightly' })"); } catch (e) {} };
  BGF.pw['25377'] = props.BGF_PW; BGF.pw[B] = 'changed-again';
  delete props['NIGHTLY_FAIL_STREAK_' + B];
  log.mail.length = 0; night();
  ok('CC one failed night: counted, not urgent', line().nightlyFail === 1 && log.mail.some(m => /울산두왕점/.test(m)) && !log.mail.some(m => /긴급/.test(m)), [line().nightlyFail, log.mail]);
  log.mail.length = 0; night();
  ok('CC the 2nd in a row: urgent mail', line().nightlyFail === 2 && log.mail.some(m => /긴급 · 2일 연속 실패/.test(m)), log.mail);
  ok('CC the other store has no streak', call('adminInfo', [], own).r.stores[0].nightlyFail === 0);
  BGF.pw[B] = props.BGF_PW_31949; night();
  ok('CC a good night clears it', line().nightlyFail === 0, line().nightlyFail);
  BGF.pw[B] = 'changed-again'; night();
  BGF.pw[B] = props.BGF_PW_31949; delete cache['bgf_session|' + B];
  call('adminImport', ['range', B, ymd(5), ymd(4)], own);
  ok("CC a hand import that does not reach yesterday keeps the streak", line().nightlyFail === 1, line().nightlyFail);
  call('adminImport', ['yesterday', B, '', ''], own);
  ok('CC a hand import of yesterday ends it', line().nightlyFail === 0, line().nightlyFail);

  // 가져오기 기록: 15 lines unless more are asked for (200 at most), none deleted
  const lgKeep = lg.data.map(x => x.slice());
  for (let i = 0; i < 700; i++) lg.appendRow(['2026-01-01 00:00:00', 'old ' + i, 0, 0, 'OK']);
  const total = lg.getLastRow() - 1, info = limit => call('adminInfo', limit === undefined ? [] : [limit], own).r;
  ok('CC log: 15 lines by default, the total beside them', info().log.length === 15 && info().logTotal === total, [info().log.length, info().logTotal, total]);
  ok('CC log: more on request, newest first, 200 at most', info(40).log.length === 40 && info(40).log[0][1] === 'old 699' && info(9999).log.length === 200 && info(1).log.length === 15 && info('x').log.length === 15);
  night();
  ok('CC log: an import deletes no line', lg.getLastRow() - 1 > total, [total, lg.getLastRow() - 1]);
  lg.data = lgKeep;
  if (accOff !== undefined) props.ACCESS_OFF = accOff; else delete props.ACCESS_OFF;
}

console.log(process.exitCode ? 'SOME FAILED' : 'ALL ' + n + ' PASSED');
