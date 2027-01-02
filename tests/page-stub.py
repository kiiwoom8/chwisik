"""Makes a copy of the staff page that runs without Apps Script, for looking at it in a browser.

    python tests/page-stub.py apps-script/Index.html <out dir>/index.html
    python -m http.server 8765 --directory <out dir>      # then open http://localhost:8765/ at 360 px

It puts a fake google.script.run (api(store, fn, args)) with two stores of made-up data in front of the page script.
Address options: ?delay=ms (server answer time, to see the loading screen), ?fail=N (the first N getBoot calls fail),
?store=31949 (a link that names the store), ?gs=1 (adds GS25 신정중앙점: 근무 일지 only, no 전산 — pos false; 김성휘 also worked there, so 근무 시간 shows three stores),
?gs=1&share=1 (신정중앙점 has a 지분 tab for the made-up partners 박하나 → 최두리: pick one of them; anyone else has no tab; ?share=pw = 최두리 still has the first password,
?sharefail=1: setShare refuses),
?closed=1 (adds last month as a closed month: 월별 합계 shows its 월별 마감 numbers),
?edge=1 (a night over last month's end: 박두왕 in 두왕점 as two rows 22:00 – 00:00 + 00:00 – 08:00, 김성휘 in 둘리점 as one row; both 10 h of last month), ?savefail=1 (saveShift / deleteShift refuse),
?nightfail=2 (관리: 두왕점's nightly import failed that many nights in a row), ?autoout=1 (saveShift answers autoClosed: 전병훈 clocked out at the saved start), ?night=1 (둘리점: the night from two days ago to yesterday is missing; 김성휘's usual shift 22:00 – 08:00, for 내가 근무했어요).
사진첩: three sample pictures in 둘리점 (drawn here into <out dir>/photo/, so keep serving that folder), none elsewhere;
uploads are kept in the page's memory. ?galfail=1: the first try of every upload fails (다시 works), ?movefail=1: movePhoto refuses (the order is kept over a reload, per tab), ?galerr=1: the list
can't be read, ?galmax=3: the photo cap the list reports (300 without it), ?galempty=1: no sample pictures, ?galauth=1: uploads answer [비밀번호] until a login, ?galm=1: every picture has a mid size (m).
?galpdf=1: two PDFs after the samples (3 pages d4…, 1 page e5…; the test puts their t / m / f files in <out dir>/photo/25377/<id>/).
Upload headers are kept in window.STUB_UPS.
?ios=1 = iPhone Safari, ?ios=2 = iPhone home-screen app; ?api=1 = the hosted copy's fetch mode.
비번 (the 비번 button on a 기록 없음 row; 되돌리기 takes it back) is kept per store; ?offfail=1: setOff refuses.
Google sign-in for the stub: after the gate's button, gPoll answers none, none, wait (staff@gmail.com), then ok
(calls without a g:… key get [접근]); ?deny=1 answers no instead of ok.
인수인계 tab (any picked name): four made-up final 인수인계 receipts in 둘리점 this month, 전*훈 marked one (내가 했어요; setHandoverBy marks / takes back,
?claimfail=1 refuses); yesterday 07:22 has two 메모 (이국환's with 정정 과부족 +1,000; setHandoverNote writes / changes / deletes, ?notefail=1 refuses); every name sees every amount; the 담당 shown is only who marked it; 두왕점 says 전산 연결 전; ?hofail=1 = getHandover refuses.
?admin=1 = this phone is the owner's: 더보기 > 접근 계정 with 2 waiting, 3 allowed, 1 cut (names: owner-set / most-used; ?accfail=1: setAccess / setAccName / setAutoAllow refuse;
?auto=1: 새 요청 자동 허용 is on, 47 h left); 더보기 > 관리 answers with made-up data (?admfail=1: its actions refuse, ?liveerr=1: 두왕점 shows an error).
?own=1 = 등급 on: 김성휘 is 관리자 (sees all), anyone else sees only their own 취식 / 원가 (월별 합계: others' 취식 '–', no 취식 합계).
Some lines are 원가 (김성휘); [원가] shows for 김성휘 (관리자). With ?admin=1 the owner's 더보기 has 이름 기준으로 보기:
off = the account sees everything even with ?own=1, on = ?own=1 applies to the picked name (?view=name starts on).
header > 취식 금액 [원가 | 매가] (any picked name): setEatPrice keeps it on that name in both stores (members[].mp); ?pricefail=1 refuses it.
The page keeps its data in localStorage: run localStorage.clear() in the console to start as a new phone.
"""
import io, os, struct, sys, re, zlib
src, out = sys.argv[1], sys.argv[2]
s = io.open(src, encoding='utf-8').read()
stub = r'''
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>
(function () {
  var Q = new URLSearchParams(location.search);
  var DELAY = Number(Q.get("delay") || 600), FAIL = Number(Q.get("fail") || 0);
  var STORES = [{ id: "25377", name: "CU 울산둘리점", short: "둘리점", chain: "CU", jeo: true, pos: true }, { id: "31949", name: "CU 울산두왕점", short: "두왕점", chain: "CU", jeo: true, pos: true }];
  if (Q.get("gs")) STORES.push({ id: "gs-sinjeong", name: "GS25 울산신정중앙점", short: "신정중앙점", chain: "GS25", jeo: false, ho: false, pos: false });
  var now = new Date(Date.now() + 540 * 60000).toISOString(), today = now.slice(0, 10), mon = today.slice(0, 7);
  var prevMon = new Date(Date.UTC(Number(mon.slice(0, 4)), Number(mon.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
  function d(n) { return new Date(Date.now() + 540 * 60000 - n * 86400000).toISOString().slice(0, 10); }
  var DB = {
    "25377": { ver: 1, members: [{ full: "김성휘", short: "성휘", hasPw: false, grade: "관리자" }, { full: "전병훈", short: "병훈", hasPw: false }, { full: "이국환", short: "국환", hasPw: true }],
      rows: [], shifts: [[2, "s1", d(1), "전병훈", "08:00", "13:00", ""], [3, "s2", d(1), "이국환", "13:00", "22:00", ""], [4, "s3", d(1), "김성휘", "22:00", "08:00", ""], [5, "s4", today, "전병훈", "08:00", "", ""]] },
    "31949": { ver: 1, members: [{ full: "김성휘", short: "성휘", hasPw: false, grade: "관리자" }, { full: "박두왕", short: "두왕", hasPw: false }],
      rows: [], shifts: [[2, "t1", d(2), "김성휘", "09:00", "15:00", ""], [3, "t2", d(2), "박두왕", "15:00", "23:00", ""], [4, "t3", d(3), "박두왕", "15:00", "23:30", ""], [5, "t4", d(5), "박두왕", "22:00", "00:00", ""], [6, "t5", d(4), "박두왕", "00:00", "08:00", ""]] },
    "gs-sinjeong": { ver: 1, members: [{ full: "김성휘", short: "성휘", hasPw: false, grade: "관리자" }, { full: "신정직원", short: "직원", hasPw: false }], rows: [],
      shifts: [[2, "g1", d(3), "김성휘", "09:00", "16:00", ""], [3, "g2", d(1), "신정직원", "16:00", "22:00", ""]] }
  };
  // ?share=1: 지분 (the server sends it to the two partners only, in getInit and getShare)
  var SHARE = Q.get("share") ? { from: "박하나", to: "최두리", at: d(100), base: { from: 40000000, to: 200000000 },
    list: [{ id: "aaaaaaaa1", date: d(70), amt: 12500000, memo: "첫 이체", by: "박하나", at: d(70) + " 10:12", ed: "" }, { id: "aaaaaaaa2", date: d(40), amt: 2000000, memo: "", by: "최두리", at: d(39) + " 09:00", ed: d(38) + " 18:20" },
      { id: "aaaaaaaa3", date: d(9), amt: 2000000, memo: "", by: "박하나", at: d(9) + " 21:40", ed: "" }] } : null;
  if (SHARE) DB["gs-sinjeong"].members.push({ full: "박하나", short: "하나", hasPw: false }, { full: "최두리", short: "두리", hasPw: false });
  function shareOf(st, me) {
    if (!SHARE || st !== "gs-sinjeong" || (me !== SHARE.from && me !== SHARE.to)) return null;
    if (Q.get("share") === "pw" && me === SHARE.to) return { pw: true };
    SHARE.list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    // the server's rule: a transfer counts in the shares from the 1st of the next month
    function on(x) { return new Date(Date.UTC(+x.slice(0, 4), +x.slice(5, 7), 1)).toISOString().slice(0, 10); }
    function sum(l) { return l.reduce(function (n, x) { return n + x.amt; }, 0); }
    SHARE.list.forEach(function (x) { x.on = on(x.date); });
    return Object.assign({ me: me, paid: sum(SHARE.list), counted: sum(SHARE.list.filter(function (x) { return x.on <= d(0); })), next: on(d(0)) }, SHARE);
  }
  if (Q.get("edge")) {   // ?edge=1: one night over last month's end entered as two rows (박두왕, 두왕점) and as one row (김성휘, 둘리점)
    var lastDay = new Date(Date.UTC(+mon.slice(0, 4), +mon.slice(5, 7) - 1, 0)).toISOString().slice(0, 10);
    DB["31949"].shifts.push([7, "e1", lastDay, "박두왕", "22:00", "00:00", ""], [8, "e2", mon + "-01", "박두왕", "00:00", "08:00", ""]);
    DB["25377"].shifts.push([9, "e3", lastDay, "김성휘", "22:00", "08:00", ""]);
  }
  // ?night=1: the night between two days ago and yesterday is missing in 둘리점 (two days ago 22:00 – 24:00 and
  // yesterday 00:00 – 08:00 empty), and 김성휘's usual shift is 22:00 – 08:00: 내가 근무했어요 on either fills that night
  if (Q.get("night")) DB["25377"].shifts.push([10, "n1", d(2), "전병훈", "08:00", "13:00", ""], [11, "n2", d(2), "이국환", "13:00", "22:00", ""]);
  var USUAL = Q.get("night") ? { "*": ["08:00", "13:00"], "김성휘": ["22:00", "08:00"] } : { "*": ["08:00", "13:00"] };
  // 퇴근 per 출근 (what the page fills in 근무 직접 입력 when 출근 is set): 김성휘 has 14:00 – 22:00 and 22:00 – 08:00, everyone 08:00 – 13:00 and 14:00 – 22:00
  var USUAL_END = { "*": { "08:00": "13:00", "14:00": "22:00" }, "김성휘": { "14:00": "22:00", "22:00": "08:00" } };
  // 김성휘 arriving at the current half hour usually stays 8 h: opening the editor at any time of day shows a 퇴근 still ahead (it counts as 근무 중)
  (function () { var m = Math.floor((Date.now() / 60000 + 540) % 1440 / 30) * 30, h = function (x) { x = (x + 1440) % 1440; return ("0" + Math.floor(x / 60)).slice(-2) + ":" + ("0" + x % 60).slice(-2); }; USUAL_END["김성휘"][h(m)] = h(m + 480); })();
  var H = 3600000, T0 = Date.now();
  var AUTO = Q.get("auto") ? { u: T0 + 47 * H + 12 * 60000, h: 48 } : null;   // ?auto=1: 새 요청 자동 허용 is on
  var ACC = [
    { e: "newstaff.kim@gmail.com", s: "wait", t: T0 - 20 * 60000, a: 0, n: "" },
    { e: "staff.two@naver.com", s: "wait", t: T0 - 30 * H, a: 0, n: "" },
    { e: "staff.one@gmail.com", s: "ok", t: T0 - 50 * H, a: T0 - 2 * H, n: "메일 링크로 허용", nm: "", u: "이민지" },
    { e: "staff.three@gmail.com", s: "ok", t: T0 - 90 * H, a: T0 - 80 * H, n: "접근 코드 쓰던 폰", nm: "서준 (주말)", u: "박서준" },
    { e: "a.very.long.address.for.testing.wrap@googlemail.com", s: "ok", t: T0 - 400 * H, a: T0 - 400 * H, n: "미리 허용" },
    { e: "stranger123@gmail.com", s: "no", t: T0 - 200 * H, a: 0, n: "", nm: "", u: "최지훈" }
  ];
  var OWN = { nm: "", u: "김성휘" };
  var VIEW = Q.get("view") === "name" ? "name" : "account";   // 보기 기준 (owner only)
  var names = ["삼각김밥 참치마요", "도시락 제육볶음", "샌드위치 햄치즈", "핫바 매콤", "우유 500ml", "김밥 불고기", "샐러드 닭가슴살", "햄버거 불고기"];
  for (var i = 0; i < 60; i++) {
    var dd = d(i % 6), t = dd + " " + ("0" + (8 + i % 12)).slice(-2) + ":" + ("0" + (i * 7 % 60)).slice(-2) + ":00";
    var who = i % 5 === 0 ? "김성휘" : i % 5 === 1 ? "전병훈" : "";
    DB["25377"].rows.push([i + 2, "k" + i, t, names[i % 8], 1 + i % 2, 1200, 1200 * (1 + i % 2), 2000, who ? (i % 13 === 5 ? "원가" : i % 2 ? "취식" : "폐기") : "", who, who, dd, "", i % 11 === 0 ? "저회전" : ""]);
  }
  for (var j = 0; j < 9; j++) { var wj = j < 4 ? "김성휘" : j < 6 ? "박두왕" : ""; DB["31949"].rows.push([j + 2, "w" + j, d(j % 3) + " 10:0" + j + ":00", names[j % 8], 1, 900, 900, 1500, wj ? (j % 3 ? "취식" : "폐기") : "", wj, wj, d(j % 3), "", ""]); }
  function eatOf(rows) {   // 서버 monthTotals_ 와 같은 방식: [[이름, 폐기 수량, 폐기 원가, 취식 수량, 취식 원가, 원가 수량, 원가 금액, 취식 매가]], todo
    var by = {}, todo = [0, 0];
    rows.forEach(function (r) {
      if (!r[8]) { if (!r[13]) { todo[0] += r[4]; todo[1] += r[6]; } return; }
      var o = by[r[9]] = by[r[9]] || [r[9], 0, 0, 0, 0, 0, 0, 0], c = r[8] === "취식" ? 3 : r[8] === "원가" ? 5 : 1;
      o[c] += r[4]; o[c + 1] += r[6]; if (c === 3) o[7] += r[7];
    });
    return { rows: Object.keys(by).map(function (k) { return by[k]; }), todo: todo };
  }
  function win(m) {   // 서버 monthWindow_ 와 같음: 전달 마지막 날 + 이 달 + 다음 달 1일 00:00 출근
    var y = +m.slice(0, 4), mm = +m.slice(5, 7), prev = new Date(Date.UTC(y, mm - 1, 0)).toISOString().slice(0, 10), next = new Date(Date.UTC(y, mm, 1)).toISOString().slice(0, 10);
    return function (s) { return (s[2] >= prev && s[2] <= m + "-31") || (s[2] === next && s[4] === "00:00"); };
  }
  /* ?pastver=N: last month has one untagged 폐기 row named 검증 상품 vN (a changed past month = another N); ?pastsalt=N: the same rows under another version */
  function pastRows(m) { return Q.get("pastver") && m === prevMon ? [[1001, "pv" + Q.get("pastver"), prevMon + "-15 12:00:00", "검증 상품 v" + Q.get("pastver"), 1, 1200, 1200, 2000, "폐기", "김성휘", "김성휘", prevMon + "-15", "", ""]] : []; }
  function month(st, m, me) {
    var o = DB[st];
    var others = STORES.filter(function (x) { return x.id !== st; }).map(function (x) {
      return { id: x.id, short: x.short, shifts: DB[x.id].shifts.filter(win(m)).map(function (s) { return [s[2], s[3], s[4], s[5]]; }), eat: m === mon ? eatOf(DB[x.id].rows) : { rows: [], todo: [0, 0] } };
    });
    var ok = m === mon, closed = !ok && Q.get("closed") ? { at: mon + "-02 00:01", rows: [["김성휘", 3, 3600, 5, 6000, 1, 1100, 10000], ["전병훈", 1, 1200, 2, 2400, 0, 0, 4000]], todo: [4, 4800] } : null;
    var out = { version: String(o.ver) + (m === prevMon && Q.get("pastver") ? "p" + Q.get("pastver") + (Q.get("pastsalt") ? "s" + Q.get("pastsalt") : "") : ""), store: st, month: m, rows: ok ? o.rows : pastRows(m), cancels: [], closed: closed, shifts: o.shifts.filter(win(m)), offs: (o.offs || []).filter(function (x) { return win(m)([0, 0, x[0], 0, x[1]]); }), usual: USUAL, usualEnd: USUAL_END, members: o.members, others: others };
    return Q.get("own") && (!Q.get("admin") || VIEW === "name") ? ownView(out, me) : out;
  }
  /* ?own=1: 등급 on (서버 viewFor_ 와 같음): 김성휘 = 관리자, the rest 직원 see their own 취식 only */
  function ownView(out, me) {
    if (me === "김성휘") return out;
    function eat(rows) { return rows.map(function (c) { return c[0] === me ? c : [c[0], c[1], c[2], 0, 0, 0, 0, 0]; }).filter(function (c) { return c[1] || c[2] || c[3] || c[4] || c[5] || c[6] || c[7]; }); }
    var o = Object.assign({}, out, { own: me || "", version: out.version + "|o:" + (me || "") });
    o.rows = out.rows.filter(function (r) { return (r[8] !== "취식" && r[8] !== "원가") || r[9] === me; });
    if (out.closed) o.closed = { at: out.closed.at, todo: out.closed.todo, rows: eat(out.closed.rows) };
    o.others = out.others.map(function (x) { return Object.assign({}, x, { eat: { rows: eat(x.eat.rows), todo: x.eat.todo } }); });
    return o;
  }
  var ADM = { liveOff: false, devPw: true, pw2: false, backups: [{ slot: "D4", name: "목요일", when: "2026-12-04 00:01" }, { slot: "D3", name: "수요일", when: "2026-12-03 00:01" }] };
  var HOBY = {};   // 인수인계 receipt (d|pos|no) -> who marked it (yesterday 07:22: 전병훈)
  var HONOTE = {};   // 인수인계 receipt (d|pos|no) -> its 메모 [{id, by, at, text, fix}] (yesterday 07:22: 이국환 with 정정 +1,000, 전병훈 text only)
  HONOTE[d(1) + "|01|2640"] = [{ id: "n1", by: "이국환", at: d(1) + " 09:10", text: "계산대 밑에서 5천원권 1장 찾았어요. 다시 세니 1,000원 남아요.", fix: 1000 }, { id: "n2", by: "전병훈", at: d(1) + " 13:02", text: "확인했어요.", fix: null }];
  var HN_SEQ = 3;
  HOBY[d(1) + "|01|2640"] = "전병훈";
  var F = {
    getBoot: function (st, me, tok) { return { init: { members: DB[st].members, months: Q.get("closed") || Q.get("edge") || Q.get("pastver") ? [mon, prevMon] : [mon], version: String(DB[st].ver), live: { label: st === "25377" ? "21:31" : "", off: false, error: false, added: 0, wait: st === "25377" ? "" : st === "31949" ? "pw" : "adapter" }, store: st, stores: STORES, meOk: true, admin: Q.get("admin") ? { wait: ACC.filter(function (a) { return a.s === "wait"; }).length, view: VIEW } : undefined, share: shareOf(st, me) || undefined }, month: month(st, mon, me) }; },
    getShare: function (st, me) { return shareOf(st, me); },
    setShare: function (st, me, tok, x) {
      if (Q.get("sharefail")) throw new Error("다른 분이 먼저 고쳤어요 (stub)");
      var i = SHARE.list.findIndex(function (e) { return e.id === x.id; }), at = new Date(Date.now() + 540 * 60000).toISOString().slice(0, 16).replace("T", " ");
      if (x.del) SHARE.list.splice(i, 1);
      else if (i < 0) SHARE.list.push({ id: x.id, date: x.date, amt: x.amt, memo: x.memo, by: me, at: at, ed: "" });
      else Object.assign(SHARE.list[i], { date: x.date, amt: x.amt, memo: x.memo, ed: at });
      return shareOf(st, me);
    },
    getAccounts: function () { if (!Q.get("admin")) throw new Error("[관리자] 사장님 Google 계정으로 들어온 폰에서만 할 수 있어요."); return { owner: "owner@gmail.com", own: OWN, list: ACC, auto: AUTO }; },
    setAccess: function (st, e, s) {
      if (Q.get("accfail")) throw new Error("저장하지 못했어요 (stub)");
      var a = ACC.filter(function (x) { return x.e === e; })[0];
      if (s === "del") ACC = ACC.filter(function (x) { return x !== a; });
      else if (a) { if (s === "ok" && a.s !== "ok") { a.a = Date.now(); a.n = "앱에서 허용"; } a.s = s; }
      else ACC.push({ e: e, s: s, t: Date.now(), a: Date.now(), n: "미리 허용" });
      var rank = { wait: 0, ok: 1, no: 2 };
      ACC.sort(function (x, y) { return rank[x.s] - rank[y.s] || (y.s === "ok" ? y.a - x.a : y.t - x.t); });
      return { owner: "owner@gmail.com", own: OWN, list: ACC, auto: AUTO };
    },
    setAutoAllow: function (st, h) {
      if (Q.get("accfail")) throw new Error("저장하지 못했어요 (stub)");
      AUTO = h ? { u: Date.now() + h * H, h: h } : null;
      if (h) ACC.forEach(function (a) { if (a.s === "wait") { a.s = "ok"; a.a = Date.now(); a.n = "자동 허용"; } });
      var rank = { wait: 0, ok: 1, no: 2 };
      ACC.sort(function (x, y) { return rank[x.s] - rank[y.s] || (y.s === "ok" ? y.a - x.a : y.t - x.t); });
      return { owner: "owner@gmail.com", own: OWN, list: ACC, auto: AUTO };
    },
    setAccName: function (st, e, nm) {
      if (Q.get("accfail")) throw new Error("저장하지 못했어요 (stub)");
      var a = e === "owner@gmail.com" ? OWN : ACC.filter(function (x) { return x.e === e; })[0];
      if (!a) throw new Error("목록에 없는 계정이에요. 새로고침해 주세요.");
      a.nm = nm;
      return { owner: "owner@gmail.com", own: OWN, list: ACC, auto: AUTO };
    },
    setOwnerView: function (st, v) { if (!Q.get("admin")) throw new Error("[관리자] (stub)"); if (Q.get("accfail")) throw new Error("저장하지 못했어요 (stub)"); VIEW = v; return { view: v }; },
    // 관리 (더보기 > 관리, ?admin=1): fake answers of the adminXxx calls (?admfail=1: every action refuses)
    adminInfo: function (st, logLimit) {
      if (!Q.get("admin")) throw new Error("[관리자] 사장님 Google 계정으로 들어온 폰에서만 할 수 있어요.");
      // per store, like the server: 미등록 count this month (no 전산 = 0), full names on shift now, live photos, nights failed in a row
      function tel(x) {
        var o = DB[x.id], n = new Date(Date.now() + 540 * 60000).getUTCHours() * 60 + new Date().getUTCMinutes();
        function min(h) { return +h.slice(0, 2) * 60 + +h.slice(3, 5); }
        x.todoCount = o ? o.rows.filter(function (r) { return !r[8] && !r[13] && String(r[2]).slice(0, 7) === mon; }).length : 0;
        x.workingNow = (o ? o.shifts : []).filter(function (s) { var day = s[2] === today ? 0 : s[2] === d(1) ? -1440 : null; if (day === null) return false; var a = day + min(s[4]), b = s[5] ? day + min(s[5]) + (min(s[5]) <= min(s[4]) ? 1440 : 0) : Infinity; return a <= n + 15 && n < b; }).map(function (s) { return s[3]; });
        x.photoCount = (PH[x.id] || []).length;
        x.nightlyFail = Q.get("nightfail") && x.id === "31949" ? Number(Q.get("nightfail")) : 0;
        return x;
      }
      var info = { host: "vm", liveOff: ADM.liveOff, devPw: ADM.devPw,
        stores: [{ id: "25377", name: "CU 울산둘리점", short: "둘리점", chain: "CU", wait: "", system: "BGF 점포시스템", liveOk: Date.now() - 120000, liveErr: "", closed: prevMon },
                 { id: "31949", name: "CU 울산두왕점", short: "두왕점", chain: "CU", wait: ADM.pw2 ? "" : "pw", system: "BGF 점포시스템", liveOk: ADM.pw2 ? Date.now() : 0, liveErr: Q.get("liveerr") ? "로그인에 실패했어요" : "", closed: "" }].concat(Q.get("gs") ? [{ id: "gs-sinjeong", name: "GS25 울산신정중앙점", short: "신정중앙점", chain: "GS25", wait: "adapter", system: "GS25 점포 전산", liveOk: 0, liveErr: "", closed: "" }] : []),
        backups: ADM.backups, log: [["2026-12-04 00:01:12", "20261202~20261203", "12", "3", "OK"], ["2026-12-03 00:01:09", "[두왕점] 20261201~20261202", "4", "0", "OK"]] };
      // 40 older lines: the server sends 15 unless more are asked for (200 at most), logTotal says how many there are
      for (var li = 0; li < 40; li++) info.log.push(["2026-11-" + ("0" + (28 - li % 28)).slice(-2) + " 00:01:00", "20261101~20261102", "4", "0", "OK"]);
      info.logTotal = info.log.length;
      info.log = info.log.slice(0, Math.max(15, Math.min(200, Math.floor(Number(logLimit) || 15))));
      info.stores.forEach(tel);
      return info;
    },
    adminSetBgfPw: function (st, id, pw) {
      if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)");
      if (pw === "bad") return { ok: false, text: "비밀번호는 저장했지만 로그인 확인에 실패했어요: 비밀번호가 맞지 않아요" };
      ADM.pw2 = true; return { ok: true, text: "로그인 확인 완료 (울산두왕점)" };
    },
    adminImport: function (st, kind, id, a, b) { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); return (id ? "CU 울산두왕점" : "CU 울산둘리점") + (kind === "today" ? ": 새 품목 2건 추가 (1.4초)" : "\n" + (a || "어제") + "~" + (b || "") + ": 전표 5장 (저회전 1장), 새 품목 0건 추가") + "\n\n(stub)"; },
    adminReclose: function (st, id, m) { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); return m + " 마감 (2026-12-04 10:00): 3명 · 취식 원가 12,000원 · 폐기 원가 34,000원 · 미등록 0원"; },
    adminLive: function (st, on) { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); ADM.liveOff = !on; return F.adminInfo(st); },
    adminBackup: function () { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); ADM.backups.unshift({ slot: "H", name: "직접", when: "2026-12-04 10:00" }); return { when: "2026-12-04 10:00", sheets: 8 }; },
    adminRestore: function (st, slot, only) { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); return { done: ["폐기목록", "직원", "출근일지"] }; },
    adminDevPw: function (st, pw) { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); ADM.devPw = !!pw; return F.adminInfo(st); },
    adminClearPw: function (st, n) { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); return n + " 님 비밀번호를 모든 점포에서 지웠어요."; },
    adminRevokeAll: function () { if (Q.get("admfail")) throw new Error("하지 못했어요 (stub)"); return true; },
    adminExport: function () { return { at: "2026-12-04 10:00", sheets: [{ name: "폐기목록", rows: [["키", "품명", "수량"], ["1-1", "삼각김밥 & <참치>", "2"]] }, { name: "직원", rows: [["이름(전체)"], ["김성휘"]] }] }; },
    // 취식 원가 / 매가로 보기: one choice per full name, in every store's roster (?pricefail=1: refused)
    setEatPrice: function (st, me, tok, mode) {
      if (Q.get("pricefail")) throw new Error("저장하지 못했어요 (stub)");
      Object.keys(DB).forEach(function (id) { DB[id].members.forEach(function (m) { if (m.full === me) { if (mode === "m") m.mp = true; else delete m.mp; } }); DB[id].ver++; });
      return { members: DB[st].members, mp: mode === "m" };
    },
    getMonth: function (st, m, known, fresh, me) { var r = month(st, m, me); return known === r.version ? null : r; },
    // 인수인계: the final POS 인수인계 receipts of the month (둘리점 only; 두왕점 has no 전산 password). ?hofail=1 refuses, a 직원 name too.
    getHandover: function (st, m, fresh, me) {
      if (Q.get("hofail")) throw new Error("전산에서 인수인계를 가져오지 못했어요: stub");
      if (st !== "25377") return { month: m, store: st, list: [], at: "", wait: "pw", err: "" };
      if (m !== mon) return { month: m, store: st, list: [], at: "12/5 02:30", wait: "", err: "" };
      function bills(n10, n5, n1, n500, n100) { return [["수표", 0, 0], ["50,000원", 0, 0], ["10,000원", n10, n10 * 10000], ["5,000원", n5, n5 * 5000], ["1,000원", n1, n1 * 1000], ["500원", n500, n500 * 500], ["100원", n100, n100 * 100], ["50원", 39, 1950], ["10원", 25, 250]]; }
      function r(day, t, who, nw, no, b, stock, extra) { var cash = b.reduce(function (a, x) { return a + x[2]; }, 0); return Object.assign({ d: d(day), t: t, pos: "01", no: no, who: who, nw: nw, cash: cash, stock: stock, diff: cash - stock, bills: b, vouchers: [["상품권오천원", 10], ["상품권만원", 7]], gifts: [] }, extra || {}); }
      var list = [
        r(0, "07:06", "전*훈", "01", "8426", bills(5, 10, 13, 37, 50), 138650),
        r(1, "21:46", "이*환", "02", "8833", bills(8, 12, 20, 30, 40), 158000, { gifts: [["10,000원", 1, 0]] }),
        r(1, "07:22", "전*훈", "01", "2640", bills(5, 10, 13, 37, 50), 142700),
        r(2, "06:50", "김*휘", "01", "3046", bills(0, 12, 26, 0, 0), 118100)
      ].filter(function (x) { return x.d.slice(0, 7) === m; });
      var all = me === "김성휘" || !!Q.get("admin");
      list = list.map(function (x) {
        var k = x.d + "|" + x.pos + "|" + x.no; x.by = HOBY[k] || "";
        var ns = HONOTE[k]; if (ns && ns.length) { x.notes = ns.slice(); x.fix = null; ns.forEach(function (n) { if (n.fix !== null) x.fix = n.fix; }); }
        return x;
      });
      return { month: m, store: st, list: list, at: "02:30", wait: "", err: "", ms: Date.now(), all: all, todo: list.filter(function (x) { return !x.by; }).length };
    },
    setHandoverBy: function (st, m, key, member, on, me) {
      if (Q.get("claimfail")) throw new Error("이미 이국환 님이 등록했어요.");
      if (on) HOBY[key] = member; else delete HOBY[key];
      return F.getHandover(st, m, false, me);
    },
    // 인수인계 메모: id "" = new, both empty = delete; own only (the owner's account deletes anyone's). ?notefail=1 refuses.
    setHandoverNote: function (st, m, key, id, member, text, fix, me) {
      if (Q.get("notefail")) throw new Error("저장하지 못했어요 (stub)");
      var ns = HONOTE[key] = HONOTE[key] || [], at = new Date(Date.now() + 540 * 60000).toISOString().slice(0, 16).replace("T", " ");
      fix = fix === "" || fix === null || fix === undefined ? null : Number(fix);
      if (!id) { if (!text && fix === null) throw new Error("메모나 정정 과부족을 적어 주세요."); ns.push({ id: "n" + HN_SEQ++, by: member, at: at, text: text, fix: fix }); }
      else {
        var i = ns.findIndex(function (n) { return n.id === id; });
        if (i < 0) throw new Error("그 메모를 찾지 못했어요. 새로고침해 주세요.");
        if (!text && fix === null) { if (ns[i].by !== member && !Q.get("admin")) throw new Error(ns[i].by + " 님이 쓴 메모예요."); ns.splice(i, 1); }
        else { if (ns[i].by !== member) throw new Error(ns[i].by + " 님이 쓴 메모는 고칠 수 없어요."); ns[i] = { id: id, by: member, at: at, text: text, fix: fix }; ns.sort(function (a, b) { return a.at < b.at ? -1 : 1; }); }
      }
      return F.getHandover(st, m, false, me);
    },
    refreshNow: function (st) { return { label: st === "25377" ? "21:32" : "", off: false, error: false, added: 0, wait: st === "25377" ? "" : st === "31949" ? "pw" : "adapter" }; },
    setTag: function (st, hint, key, type, member, m, note, me) { var o = DB[st]; if (type === "원가" && member !== "김성휘") throw new Error("원가는 관리자 · 매니저만 등록할 수 있어요."); o.rows.forEach(function (r) { if (r[1] === key) { r[8] = type; r[9] = type ? member : ""; r[10] = type ? member : ""; } }); o.ver++; return month(st, m, me || member); },
    addMember: function (st, full) { DB[st].members.push({ full: full, short: full.slice(1), hasPw: false }); return DB[st].members; },
    saveShift: function (st, key, date, member, a, b, memo, m) {
      if (Q.get("savefail")) throw new Error("다른 기록과 겹쳐요 (stub)");
      var o = DB[st], hit = null;
      o.shifts.forEach(function (s) { if (key && s[1] === key) hit = s; });
      if (hit) { hit[2] = date; hit[4] = a; hit[5] = b; hit[6] = memo; } else o.shifts.push([99, "n" + Date.now(), date, member, a, b, memo]);
      o.ver++; var res = month(st, m); if (Q.get("autoout")) res.autoClosed = [["전병훈", a]]; return res;
    },
    setOff: function (st, parts, on, member, m) {
      if (Q.get("offfail")) throw new Error("그 시간에 근무 기록이 있어요. (stub)");
      var o = DB[st]; o.offs = o.offs || [];
      parts.forEach(function (p) {
        function hit(x) { return x[0] === p[0] && x[1] < p[2] && p[1] < x[2]; }
        var old = o.offs.filter(hit);
        o.offs = o.offs.filter(function (x) { return !hit(x); });
        if (on) o.offs.push([p[0], p[1], p[2], member]);
        else old.forEach(function (x) {
          if (x[1] < p[1]) o.offs.push([x[0], x[1], p[1], x[3]]);
          if (p[2] < x[2]) o.offs.push([x[0], p[2], x[2], x[3]]);
        });
      });
      o.ver++; return month(st, m);
    },
    deleteShift: function (st, key, member, m) {
      if (Q.get("savefail")) throw new Error("기록을 찾지 못했어요 (stub)");
      var o = DB[st]; o.shifts = o.shifts.filter(function (s) { return s[1] !== key; }); o.ver++; return month(st, m);
    },
    getPage: function () { return null; },
    login: function () { window.STUB_LOGGED = true; return { token: "tok" }; },
    gPoll: function (st, n, old) {
      var k = (window.STUB_POLLS = (window.STUB_POLLS || 0) + 1);
      if (k <= 2) return { s: "none" };
      if (k <= 3) return { s: "wait", email: "staff@gmail.com" };
      if (Q.get("deny")) return { s: "no", email: "staff@gmail.com" };
      return { s: "ok", email: "staff@gmail.com", dev: "g:staff@gmail.com:" + "s".repeat(32) };
    }
  };
  // 사진첩: Code.gs getPhotos / setPhotoTitle / deletePhoto and the VM's POST /api/photo (a fake XMLHttpRequest)
  var PH = { "25377": Q.get("galempty") ? [] : [
    { id: "a1".repeat(16), t: "튀김 조리 시간", by: "김성휘", at: d(1) + " 09:12" },
    { id: "b2".repeat(16), t: "즉석 커피 기계 청소하는 방법 (아침 근무자)", by: "전병훈", at: d(3) + " 14:40" },
    { id: "c3".repeat(16), t: "", by: "이국환", at: d(9) + " 22:05" }] };
  if (Q.get("galpdf")) PH["25377"] = PH["25377"].concat([
    { id: "d4".repeat(16), t: "위생 교육 자료", by: "김성휘", at: d(10) + " 11:00", x: "pdf", pg: 3, m: true },
    { id: "e5".repeat(16), t: "공지 한 장", by: "전병훈", at: d(11) + " 11:00", x: "pdf", pg: 1, m: true }]);
  var GONE = {}, FAILED = {};
  try { PH = JSON.parse(sessionStorage.getItem("stubPH")) || PH; } catch (e) {}
  // ?galn=N: N pictures with ids 0000…, 0101… (hex of i, 32 characters); ?galonly=id,id: keep only those (a picture deleted on the server)
  if (Q.get("galn")) PH["25377"] = Array.apply(null, Array(Number(Q.get("galn")))).map(function (x, i) { return { id: ("0" + i.toString(16)).slice(-2).repeat(16), t: "사진 " + (i + 1), by: "김성휘", at: d(1) + " 09:" + ("0" + i).slice(-2) }; });
  if (Q.get("galonly")) PH["25377"] = PH["25377"].filter(function (p) { return Q.get("galonly").split(",").indexOf(p.id) >= 0; });
  function keep() { sessionStorage.setItem("stubPH", JSON.stringify(PH)); }
  // photo links: e = expiry in MILLISECONDS (Date.now()), like Code.gs / vm. Default: one link kept for 12 h (a revisit gets the same one).
  // ?linkexp=1: already expired. ?linkv=N: a renewed link (new signature s=stubN, 12 h from now).
  function photoQ() {
    if (Q.get("linkexp")) return "e=1&s=stub";
    if (Q.get("linkv")) return "e=" + (Date.now() + 12 * 3600000) + "&s=stub" + Q.get("linkv");
    var le = Number(localStorage.getItem("stubLE"));
    if (!(le > Date.now() + 3600000)) { le = Date.now() + 12 * 3600000; try { localStorage.setItem("stubLE", String(le)); } catch (x) {} }
    return "e=" + le + "&s=stub";
  }
  function lead(me) { return me === "김성휘" || !!Q.get("admin"); }
  function photos(st, me) {
    return { base: location.origin, mv: !!me || !!Q.get("admin"), max: Number(Q.get("galmax") || 300), list: (PH[st] || []).map(function (p) { return Object.assign({ w: 900, h: 1200, n: 50000, x: "png", m: !!Q.get("galm"), ed: p.by === me || lead(me), q: photoQ() }, p); }) };
  }
  F.getPhotos = function (st, me) { if (Q.get("galerr")) throw new Error("사진 목록을 읽지 못했어요 (stub)"); return photos(st, me); };
  F.movePhoto = function (st, id, next, me) {
    if (Q.get("movefail")) throw new Error("순서를 저장하지 못했어요 (stub)");
    var l = PH[st] || [], at = function (v) { for (var i = 0; i < l.length; i++) if (l[i].id === v) return i; return -1; };
    if (at(id) < 0 || (next && at(next) < 0)) throw new Error("없는 사진이에요.");
    if (id !== next) { var p = l.splice(at(id), 1)[0]; l.splice(next ? at(next) : l.length, 0, p); keep(); }
    return photos(st, me);
  };
  F.setPhotoTitle = function (st, id, t, me) {
    var p = (PH[st] || []).filter(function (x) { return x.id === id; })[0];
    if (!p) throw new Error("없는 사진이에요.");
    p.t = t; keep(); return photos(st, me).list.filter(function (x) { return x.id === id; })[0];
  };
  F.deletePhoto = function (st, id, on, me) {
    var l = PH[st] = PH[st] || [];
    if (on) l.forEach(function (p, i) { if (p.id === id) { GONE[id] = { p: p, i: i }; l.splice(i, 1); } });
    else if (GONE[id]) l.splice(GONE[id].i, 0, GONE[id].p);
    keep();
    return photos(st, me);
  };
  window.XMLHttpRequest = function () {
    var x = this, url = "";
    x.upload = {};
    x.open = function (m, u) { url = u; };
    x.setRequestHeader = function () {};
    x.send = function (body) {
      body.text().then(function (s) {
        var h = JSON.parse(s.slice(0, s.indexOf("\n"))), step = 0;
        (window.STUB_UPS = window.STUB_UPS || []).push(h);
        calls.push(h.store + ":upload:" + h.thumb + "/" + body.size + " " + h.w + "x" + h.h + " " + url);
        var t = setInterval(function () {
          step += 1;
          if (x.upload.onprogress) x.upload.onprogress({ lengthComputable: true, loaded: step, total: 5 });
          if (step < 5) return;
          clearInterval(t);
          var out;
          if (Q.get("galauth") && !window.STUB_LOGGED) out = { ok: false, err: "[비밀번호] 비밀번호를 다시 넣어 주세요 (stub)" };
          else if (Q.get("galfail") && !FAILED[h.id]) { FAILED[h.id] = 1; out = { ok: false, err: "올리지 못했어요 (stub)" }; }
          else {
            (PH[h.store] = PH[h.store] || []).unshift(Object.assign({ id: h.id, t: h.t, by: h.member, at: d(0) + " 10:00" }, h.pg ? { x: "pdf", pg: h.pg, m: !!h.mid } : {}));
            keep();
            out = { ok: true, r: { photo: photos(h.store, h.member).list[0] } };
          }
          x.status = 200; x.responseText = JSON.stringify(out); x.onload();
        }, DELAY / 3);
      });
    };
  };
  var calls = window.STUB_CALLS = [];
  function runner() {
    var ok = function () {}, bad = function () {};
    var r = {
      withSuccessHandler: function (f) { ok = f; return r; }, withFailureHandler: function (f) { bad = f; return r; },
      api: function (st, fn, args, dev) {
        calls.push(st + ":" + fn);
        setTimeout(function () {
          if (navigator.onLine === false) { bad(new Error("인터넷에 연결되지 않았어요 (stub)")); return; }   // ?offline: Playwright set_offline
          if (fn !== "getPage" && fn !== "gPoll" && !/^g:/.test(dev || "")) { bad(new Error("[접근] Google 계정으로 들어와 주세요.")); return; }
          if (FAIL > 0 && fn === "getBoot") { FAIL--; bad(new Error("stub fail")); return; }
          if (!DB[st]) { bad(new Error("없는 점포예요. 점포를 다시 골라 주세요.")); return; }
          try { ok(JSON.parse(JSON.stringify(F[fn].apply(null, [st].concat(args)) || null))); } catch (e) { bad(e); }
        }, fn === "getMonth" ? Math.min(DELAY, 400) : DELAY);
      }
    };
    return r;
  }
  /* ?ios=1: an iPhone in Safari (?ios=2: the home-screen app). ?api=1: the hosted copy's mode (CHWISIK_API + fetch). */
  if (Q.get("ios")) {
    Object.defineProperty(navigator, "userAgent", { get: function () { return "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"; } });
    if (Q.get("ios") === "2") Object.defineProperty(navigator, "standalone", { get: function () { return true; } });
  }
  if (Q.get("api")) {
    window.CHWISIK_API = "https://stub.invalid/exec";
    var realFetch = window.fetch;
    window.fetch = function (url, opt) {
      if (url !== window.CHWISIK_API) return realFetch.apply(this, arguments);
      var b = JSON.parse(opt.body);
      if (navigator.onLine === false) return Promise.reject(new TypeError("Failed to fetch"));
      return new Promise(function (resolve) {
        calls.push((b.store || "") + ":" + b.fn);
        setTimeout(function () {
          var out;
          if (b.fn !== "getPage" && b.fn !== "gPoll" && !/^g:/.test(b.dev || "")) out = { ok: false, err: "[접근] Google 계정으로 들어와 주세요." };
          else if (!DB[b.store || "25377"]) out = { ok: false, err: "없는 점포예요. 점포를 다시 골라 주세요." };
          else { try { out = { ok: true, r: JSON.parse(JSON.stringify(F[b.fn].apply(null, [b.store || "25377"].concat(b.args)) || null)) }; } catch (e) { out = { ok: false, err: e.message }; } }
          resolve({ ok: true, json: function () { return Promise.resolve(out); } });
        }, DELAY);
      });
    };
  }
  window.google = { script: { url: { getLocation: function (cb) { setTimeout(function () { cb({ parameter: { store: Q.get("store") || "" } }); }, 30); } } } };
  Object.defineProperty(window.google.script, "run", { get: runner });
})();
</script>
'''
s = s.replace('<base target="_top">', stub, 1)
io.open(out, 'w', encoding='utf-8').write(s)

def png(w, h, color):
    """A tall sheet with dark lines, like a printed manual."""
    rows = b''
    for y in range(h):
        row = bytearray(color * w)
        if y % 90 < 26 and 80 < y < h - 80:
            row[60 * 3:(w - 60 - (y // 90 % 4) * 90) * 3] = bytes((40, 40, 40)) * (w - 120 - (y // 90 % 4) * 90)
        rows += b'\0' + bytes(row)
    def chunk(k, v): return struct.pack('>I', len(v)) + k + v + struct.pack('>I', zlib.crc32(k + v))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')

for pid, color in (('a1', (255, 236, 179)), ('b2', (200, 230, 255)), ('c3', (214, 245, 214))):
    d = os.path.join(os.path.dirname(os.path.abspath(out)), 'photo', '25377', pid * 16)
    os.makedirs(d, exist_ok=True)
    data = png(900, 1200, bytes(color))
    for kind in ('t', 'm', 'f'):
        with open(os.path.join(d, kind), 'wb') as f:
            f.write(data)
print('stub page written')
