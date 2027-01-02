"""Cache of the staff page (design on the team board, 아윤): kept months, the photo list, and photos in IndexedDB.

Runs in a real (headless) Chrome at 360 px against the page stub and a local photo server that counts every picture
download. Each case is a phone: a browser context with its own localStorage and IndexedDB.

    python tests/cache_test.py            the cases (PASS / FAIL per case; exit 1 if any fail)
    python tests/cache_test.py numbers    load times: first visit, revisit, revisit with new links, offline
                                          (throttled 4G for the page and its pictures; the stub answers after 600 ms)

Needs playwright and Chrome (or Edge / the bundled Chromium). Run it next to the other page tests; it takes about a minute.
"""
import functools, http.server, json, os, statistics, struct, subprocess, sys, tempfile, threading, time, zlib
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = tempfile.mkdtemp(prefix="cache-")
subprocess.run([sys.executable, os.path.join(ROOT, "tests", "page-stub.py"), os.path.join(ROOT, "apps-script", "Index.html"),
                os.path.join(OUT, "index.html")], check=True)
SEED = {"chwisik.dev": "g:staff@gmail.com:" + "s" * 32, "chwisik.store": "25377", "chwisik.me": "김성휘"}
SEED_ONCE = "var seed = %s; if (!localStorage.getItem('chwisik.seeded')) { for (var k in seed) localStorage.setItem(k, seed[k]); localStorage.setItem('chwisik.seeded', '1'); }" % json.dumps(SEED)
LOADED = "(function () { var l = document.getElementById('loading'); return !!l && l.hidden; })()"
GRID_LOADED = ("(n) => { var ts = [...document.querySelectorAll('#galGrid .gtile[data-id] img')];"
               " return ts.length >= n && ts.every(function (i) { return i.complete && i.naturalWidth > 0; }); }")
VIEW_LOADED = "(function () { var i = document.getElementById('gvImg'); return !!i && i.complete && i.naturalWidth > 0; })()"
IDB_KEYS = """() => new Promise(function (res) {
  try {
    var r = indexedDB.open('chwisik-pic');
    r.onerror = function () { res(null); };
    r.onsuccess = function () {
      var db = r.result;
      if (!db.objectStoreNames.contains('pic')) { db.close(); res([]); return; }
      var out = [], c = db.transaction('pic').objectStore('pic').openCursor();
      c.onerror = function () { res(null); };
      c.onsuccess = function (e) {
        var cur = e.target.result;
        if (!cur) { db.close(); res(out); return; }
        out.push([String(cur.key), cur.value && cur.value.size || 0]); cur.continue();
      };
    };
  } catch (e) { res(null); }
})"""
# IndexedDB and storage overrides (added to a phone's context, they apply to every page opened after)
NO_IDB = "Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });"
HANG_IDB = "IDBFactory.prototype.open = function () { return {}; };"   # never answers
FULL_IDB = "IDBObjectStore.prototype.put = IDBObjectStore.prototype.add = function () { throw new DOMException('full', 'QuotaExceededError'); };"
FULL_LS = "Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); };"
# full until the kept months are given up: a write works only once no chwisik.cache.m.* is left
FULL_WHILE_KEPT = """(function () {
  var real = Storage.prototype.setItem; window.__refused = 0;
  Storage.prototype.setItem = function () {
    for (var i = 0; i < localStorage.length; i++) if (localStorage.key(i).indexOf('chwisik.cache.m.') === 0) { window.__refused++; throw new DOMException('full', 'QuotaExceededError'); }
    return real.apply(this, arguments);
  };
})();"""
QUOTA_20MB = "navigator.storage.estimate = function () { return Promise.resolve({ quota: 20 * 1024 * 1024, usage: 0 }); };"

VOID_TAB = ".tab[data-view=void]"   # the 폐기 tab of the month
IDS = ["%02x" % i * 16 for i in range(8)]   # the stub's 32-character picture ids for ?galn=N
SIZES = {"t": (60, 110), "m": (260, 256), "f": (600, 580)}


def png(w, h):
    rows = b"".join(b"\0" + os.urandom(w * 3) for _ in range(h))   # random pixels: the file keeps its size
    def chunk(k, v): return struct.pack(">I", len(v)) + k + v + struct.pack(">I", zlib.crc32(k + v))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


BYTES = {k: png(*v) for k, v in SIZES.items()}   # t ~20 KB, m ~200 KB, f ~1 MB
LOG = []   # (kind, store, id) of every picture download, in order


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=OUT, **k)

    def log_message(self, *a):
        pass

    def guess_type(self, path):
        t = super().guess_type(path)
        return "text/html; charset=utf-8" if t == "text/html" else t   # else the page is read as Latin-1 on a slow line

    def do_GET(self):
        part = self.path.split("?")[0].split("/")
        if len(part) == 5 and part[1] == "photo" and part[4] in BYTES:
            LOG.append((part[4], part[2], part[3]))
            body = BYTES[part[4]]
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return super().do_GET()


SRV = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=SRV.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/index.html" % SRV.server_address[1]
ORIGIN = BASE[:-len("index.html")]


def launch(p):
    for channel in ("chrome", "msedge", None):
        try:
            return p.chromium.launch(channel=channel, headless=True) if channel else p.chromium.launch(headless=True)
        except Exception:
            continue
    raise SystemExit("no Chrome, Edge or Chromium for playwright")


def new_ctx(browser, init=""):
    ctx = browser.new_context(viewport={"width": 360, "height": 740}, is_mobile=True, has_touch=True,
                              locale="ko-KR", service_workers="block")
    ctx.add_init_script(SEED_ONCE)
    if init:
        ctx.add_init_script(init)
    return ctx


def open_page(ctx, query="", delay=600):
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.goto(BASE + "?delay=%d&%s" % (delay, query), wait_until="domcontentloaded")
    return page


def wait_list(page, timeout=30000):
    page.wait_for_function(LOADED, timeout=timeout, polling=20)


def set_ls(ctx, kv=None, remove=()):
    """Sets / removes localStorage keys of this phone from a page-less address (no page script runs)."""
    p = ctx.new_page()
    p.goto(ORIGIN + "nothing.txt")
    p.evaluate("([kv, rm]) => { for (var k in kv) localStorage.setItem(k, kv[k]); rm.forEach(function (k) { localStorage.removeItem(k); }); }",
               [kv or {}, list(remove)])
    p.close()


def shown(page, text):
    return page.evaluate("(t) => document.body.innerText.indexOf(t) >= 0", text)


def open_gallery(page, n, timeout=20000):
    page.click("#galBtn")
    page.wait_for_function(GRID_LOADED, arg=n, timeout=timeout, polling=20)


def open_view(page, i, kind=None, timeout=15000):
    """Opens picture i of the gallery in the viewer; waits until a picture of that kind came over the wire (if kind is
    given) and until the viewer shows a picture."""
    tiles = page.query_selector_all("#galGrid .gtile[data-id]")
    tiles[i].click()
    wait_view(page, tiles[i].get_attribute("data-id"), kind, timeout)


def wait_view(page, pid, kind=None, timeout=15000):
    t0 = time.time()
    while kind and ((kind, "25377", pid) not in LOG) and time.time() - t0 < timeout / 1000:
        page.wait_for_timeout(50)
    page.wait_for_function(VIEW_LOADED, timeout=timeout, polling=20)


def idb_keys(page):
    return page.evaluate(IDB_KEYS)


def wait_idb(page, want, timeout=5000):
    """Waits until the phone holds what `want` (a test on the list of kept picture keys) asks for; returns the keys."""
    t0 = time.time()
    while True:
        keys = [k for k, _ in (idb_keys(page) or [])]
        if want(keys) or time.time() - t0 > timeout / 1000:
            return keys
        page.wait_for_timeout(50)


def kept_ls(page):
    """Names of the kept lists in localStorage: this month (chwisik.cache), past months (.m.), the photo list (.gal.)."""
    return page.evaluate("Object.keys(localStorage).filter(function (k) { return /^chwisik\\.cache(\\.|$)/.test(k); }).sort()")


def go_offline(ctx):
    """Offline the way a phone with the page already open sees it: the page reads navigator.onLine = false (the stub's
    fake server then fails), and its picture requests fail. The page itself still comes from this machine."""
    ctx.add_init_script("Object.defineProperty(navigator, 'onLine', { get: function () { return false; } });")
    ctx.route("**/photo/**", lambda route: route.abort())


def downloads(since, kind=None):
    return [x for x in LOG[since:] if kind is None or x[0] == kind]


def prev_void(page):
    """‹ then the 폐기 tab (where last month's one row is), without waiting for the answer."""
    page.click("#mPrev")
    page.click(VOID_TAB)


def past_month(page):
    """Opens last month with ‹ and waits until its one row is on the screen (it is then kept on the phone)."""
    page.click("#mPrev")
    page.wait_for_function(LOADED, timeout=30000)
    page.click(VOID_TAB)   # the row is a 폐기 line: shown on that tab
    page.wait_for_function("(t) => document.body.innerText.indexOf(t) >= 0", arg="검증 상품 v1", timeout=30000)
    page.wait_for_timeout(300)


# ---------- cases ----------

def case_late_boot_keeps_month(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); p.close()
    p = open_page(ctx, "pastver=2", delay=2000); wait_list(p)
    p.click("#mPrev"); p.click(VOID_TAB)
    p.wait_for_timeout(2900)
    ok = shown(p, "검증 상품 v2") and not shown(p, "검증 상품 v1") and not p.errors
    p.click("#mNext"); p.wait_for_timeout(700)
    back = p.evaluate(LOADED) and not shown(p, "검증 상품 v2")
    ctx.close()
    return ok and back, "late first answer: last month stays on screen and is renewed (%s), then this month opens (%s)" % (ok, back)


def case_restart_last_month_no_skeleton(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); p.close()
    p = open_page(ctx, "pastver=1", delay=3000); wait_list(p)          # restart: the current month is drawn from the phone
    p.click("#mPrev"); p.click(VOID_TAB)
    drawn = p.evaluate(LOADED) and shown(p, "검증 상품 v1")            # at once, before the server answers (3 s)
    ctx.close()
    return drawn, "last month after a restart: drawn at once (no skeleton)"


def case_same_answer_no_redraw(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); p.close()
    p = open_page(ctx, "pastver=1&pastsalt=2", delay=600); wait_list(p); p.wait_for_timeout(1200)   # same rows under a new version: a full answer comes
    p.click("#mPrev"); p.click(VOID_TAB)
    p.evaluate("window.__muts = 0; window.__obs = new MutationObserver(function (r) { window.__muts += r.length; });"
               " window.__obs.observe(document.querySelector('#list'), { childList: true, subtree: true, characterData: true });")
    p.wait_for_timeout(1200)
    muts = p.evaluate("window.__muts")
    came = p.evaluate("Object.keys(localStorage).some(function (k) { return k.indexOf('chwisik.cache.m.') === 0 && JSON.parse(localStorage.getItem(k)).month.version.indexOf('p1s2') > 0; })")
    ctx.close()
    return muts == 0 and came, "same rows in a new answer (came: %s): the list is not redrawn (%s DOM changes after the kept draw)" % (came, muts)


def case_changed_month_replaced(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); p.close()
    p = open_page(ctx, "pastver=2", delay=3000); wait_list(p)
    p.click("#mPrev"); p.click(VOID_TAB)
    first = shown(p, "검증 상품 v1")                                     # the kept one first
    p.wait_for_function("(t) => document.body.innerText.indexOf(t) >= 0", arg="검증 상품 v2", timeout=8000)
    old_left = shown(p, "검증 상품 v1")
    ctx.close()
    return first and not old_left, "changed month: kept one first, then replaced by the new answer (v1 gone)"


def case_other_name_no_kept(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); p.close()
    set_ls(ctx, {"chwisik.me": "전병훈"})
    p = open_page(ctx, "pastver=1", delay=3000)
    p.wait_for_timeout(400)
    skeleton = not p.evaluate(LOADED)          # this name has nothing kept yet: the skeleton stays until the answer
    prev_void(p)
    leak = shown(p, "검증 상품 v1")
    ctx.close()
    return skeleton and not leak, "other name (전병훈): no kept data of 김성휘 shown (skeleton until the answer)"


def case_view_switch_no_kept(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "admin=1&own=1&view=name&pastver=1", delay=900); wait_list(p); past_month(p)
    p.click("#mNext"); p.wait_for_function(LOADED, timeout=8000); p.wait_for_timeout(1200)
    before = kept_ls(p)
    p.click("#moreBtn"); p.wait_for_timeout(500); p.click("#viewItem")   # the same person, the other view (the menu slides open first)
    try:                                                                # the moment the kept months go, this month's list is gone too
        p.wait_for_function("!Object.keys(localStorage).some(function (k) { return k === 'chwisik.cache' || k.indexOf('chwisik.cache.m.') === 0; })", timeout=5000, polling=10)
        wiped = True
    except Exception:
        wiped = False
    p.click("#mPrev")
    skeleton = not p.evaluate(LOADED)                                   # nor is it still held in memory
    ctx.close()
    had = "chwisik.cache" in before and any(".m." in k for k in before)
    return had and wiped and skeleton, "view switch (이름 기준으로 보기): kept before %s, wiped %s, last month waits for the answer %s" % (had, wiped, skeleton)


def case_gate_wipes_kept(browser):
    ctx = new_ctx(browser)
    q = "pastver=1&galn=3&galm=1&linkv=1"
    p = open_page(ctx, q); wait_list(p); past_month(p); open_gallery(p, 3)
    had = len(wait_idb(p, lambda ks: len(ks) >= 3)) >= 3 and len(kept_ls(p)) >= 3   # this month, last month, the photo list
    p.close()
    set_ls(ctx, None, remove=["chwisik.dev"])                           # the phone's Google sign-in is gone
    p = open_page(ctx, q, delay=600)
    p.wait_for_function("document.body.classList.contains('gated')", timeout=15000)
    lists = kept_ls(p)
    p.wait_for_timeout(500)
    pics = wait_idb(p, lambda ks: not ks, timeout=3000)
    ctx.close()
    return had and lists == [] and pics == [], "gate: kept before %s; every kept list (left: %s) and picture (left: %d) is wiped" % (had, lists, len(pics))


def case_other_store_no_kept(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); p.close()
    set_ls(ctx, {"chwisik.store": "31949"})
    p = open_page(ctx, "pastver=1", delay=3000)
    p.wait_for_timeout(400)
    ok = (not p.evaluate(LOADED)) and not shown(p, "검증 상품 v1")
    ctx.close()
    return ok, "other store (두왕점): nothing of 둘리점's kept data is drawn"


def case_deleted_photo_blob_gone(browser):
    ctx = new_ctx(browser)
    q = "galn=3&galm=1&linkv=1"
    p = open_page(ctx, q); wait_list(p); open_gallery(p, 3); open_view(p, 2, kind="f"); p.close()
    p = open_page(ctx, q + "&galonly=%s,%s" % (IDS[0], IDS[1]))                 # the third picture was deleted on the server
    wait_list(p); open_gallery(p, 2)
    p.wait_for_timeout(800)
    keys = [k for k, _ in (idb_keys(p) or [])]
    gone = not any(IDS[2] in k for k in keys)
    kept = any(IDS[0] in k for k in keys) and any(IDS[1] in k for k in keys)
    ctx.close()
    return gone and kept, "deleted picture: its files are gone from IndexedDB (left: %s)" % [k for k in keys if IDS[2] in k]


def case_renewed_links_no_download(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "galn=3&galm=1&linkv=1"); wait_list(p); open_gallery(p, 3); open_view(p, 0)
    for _ in range(60):
        ks = [k for k, _s in (idb_keys(p) or [])]
        if any(k.endswith(IDS[0] + "/f") for k in ks) and any(k.endswith(IDS[1] + "/m") for k in ks): break
        p.wait_for_timeout(50)
    p.wait_for_timeout(600); p.close()
    mark = len(LOG); had = set(LOG)
    p = open_page(ctx, "galn=3&galm=1&linkv=2"); wait_list(p); open_gallery(p, 3); open_view(p, 0)
    p.wait_for_timeout(500)
    again = [x for x in downloads(mark) if x in had]
    ctx.close()
    return not again, "links renewed (new signature): %d picture downloads again (want 0)" % len(again)


def case_offline_reopen(browser):
    ctx = new_ctx(browser)
    q = "pastver=1&galn=3&galm=1&linkv=1"
    p = open_page(ctx, q); wait_list(p); past_month(p); open_gallery(p, 3); open_view(p, 0, kind="f")
    wait_idb(p, lambda ks: any(k.endswith(IDS[0] + "/f") for k in ks)); p.close()
    go_offline(ctx)
    p = open_page(ctx, q, delay=3000)
    got = {}
    def step(name, f):
        try:
            f(); got[name] = True
        except Exception:
            got[name] = False
    def last_month():
        prev_void(p)
        p.wait_for_function("(t) => document.body.innerText.indexOf(t) >= 0", arg="검증 상품 v1", timeout=2000, polling=20)
    def original():                                                     # the original's own width: no smaller size standing in for it
        open_view(p, 0, timeout=3000)
        p.wait_for_function("(w) => { var i = document.getElementById('gvImg'); return i.naturalWidth === w && !i.classList.contains('soft'); }", arg=SIZES["f"][0], timeout=3000, polling=20)
    step("list", lambda: p.wait_for_function(LOADED, timeout=2500, polling=20))
    step("last month", last_month)
    step("pictures", lambda: open_gallery(p, 3, timeout=3000))
    step("original", original)
    ctx.close()
    return all(got.values()), "offline reopen: " + ", ".join("%s %s" % x for x in got.items())


def idb_case(browser, init, label):
    ctx = new_ctx(browser, init)
    p = open_page(ctx, "galn=3&galm=1&linkv=1"); wait_list(p)
    open_gallery(p, 3); open_view(p, 0)
    ctx.close()
    return not p.errors, "%s: gallery and viewer still work, no page error (errors: %s)" % (label, p.errors[:2])


def case_idb_missing(browser): return idb_case(browser, NO_IDB, "IndexedDB missing")
def case_idb_hanging(browser): return idb_case(browser, HANG_IDB, "IndexedDB never answers")
def case_idb_full(browser): return idb_case(browser, FULL_IDB, "IndexedDB full")


def case_localstorage_full_updates(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); p.close()
    ctx.add_init_script(FULL_LS)                                        # from now on no write to localStorage works
    p = open_page(ctx, "pastver=2", delay=600); wait_list(p)
    p.click("#mPrev"); p.click(VOID_TAB)
    p.wait_for_function("(t) => document.body.innerText.indexOf(t) >= 0", arg="검증 상품 v2", timeout=8000)
    ok = not p.errors
    ctx.close()
    return ok, "localStorage takes nothing: the page still shows the server's month, no error (errors: %s)" % p.errors[:2]


def case_localstorage_full_gives_up_months(browser):
    ctx = new_ctx(browser)
    p = open_page(ctx, "pastver=1"); wait_list(p); past_month(p); had = any(".m." in k for k in kept_ls(p)); p.close()
    set_ls(ctx, None, remove=["chwisik.cache"])
    ctx.add_init_script(FULL_WHILE_KEPT)
    p = open_page(ctx, "pastver=1", delay=300); wait_list(p)            # the first answer wants to keep this month
    p.wait_for_timeout(300)
    refused, stored = p.evaluate("[window.__refused, !!localStorage.getItem('chwisik.cache')]")
    ok = had and refused > 0 and stored and not p.errors
    ctx.close()
    return ok, "localStorage full of kept months: a refused write (%d) gives them up and then works (%s)" % (refused, stored)


def case_cap_eviction_order(browser):
    ctx = new_ctx(browser, QUOTA_20MB)                                  # quota 20 MB -> the cap is 10 % = 2 MB
    p = open_page(ctx, "galn=4&galm=1&linkv=1"); wait_list(p); open_gallery(p, 4)
    open_view(p, 0, kind="f")
    for i in range(1, 4):                       # the viewer's next picture: its mid size, then its original
        p.click("#gvNext")
        wait_view(p, IDS[i], kind="f")
    p.wait_for_timeout(1000)
    keys = idb_keys(p) or []
    total = sum(size for _, size in keys)
    kinds = {k: [x for x, _ in keys if x.endswith("/" + k)] for k in ("t", "m", "f")}
    newest_f = "/%s/f" % IDS[3]
    ok = total <= 2 * 1024 * 1024 and len(kinds["m"]) == 4 and len(kinds["t"]) == 4 and len(kinds["f"]) == 1 \
        and all(k.endswith(newest_f) for k in kinds["f"])
    ctx.close()
    return ok, "cap 2 MB: %d bytes kept; f %d (newest only), m %d, t %d" % (total, len(kinds["f"]), len(kinds["m"]), len(kinds["t"]))


CASES = [case_late_boot_keeps_month, case_restart_last_month_no_skeleton, case_same_answer_no_redraw, case_changed_month_replaced,
         case_other_name_no_kept, case_view_switch_no_kept, case_gate_wipes_kept, case_other_store_no_kept,
         case_deleted_photo_blob_gone, case_renewed_links_no_download, case_offline_reopen,
         case_idb_missing, case_idb_hanging, case_idb_full, case_localstorage_full_updates,
         case_localstorage_full_gives_up_months, case_cap_eviction_order]


def run_cases(browser, cases=None):
    fails = 0
    cases = CASES if cases is None else cases
    for case in cases:
        LOG.clear()
        try:
            ok, text = case(browser)
            ok = bool(ok) if not isinstance(ok, tuple) else bool(ok[0])
        except Exception as e:
            ok, text = False, "%s: %s" % (case.__name__, str(e).splitlines()[0][:160])
        fails += 0 if ok else 1
        print("%s  %s" % ("PASS" if ok else "FAIL", text), flush=True)
    print("%d of %d cases failed" % (fails, len(cases)))
    return fails


# ---------- load times (throttled 4G) ----------

def throttle(ctx, page):
    cdp = ctx.new_cdp_session(page)
    cdp.send("Network.enable")
    mbps = 9 * 1024 * 1024 // 8   # DevTools' Fast 4G preset: 170 ms, 9 Mbps
    cdp.send("Network.emulateNetworkConditions", {"offline": False, "latency": 170,
                                                   "downloadThroughput": mbps, "uploadThroughput": mbps})


def ms_since(t0):
    return round((time.perf_counter() - t0) * 1000)


def timed_last_month(page, timeout=30000):
    """Clicks ‹ and returns the ms until last month's row is on the screen (None if it never shows)."""
    t0 = time.perf_counter()
    page.click("#mPrev")
    try:
        page.wait_for_function(LOADED, timeout=timeout)
        page.click(VOID_TAB)
        page.wait_for_function("(t) => document.body.innerText.indexOf(t) >= 0", arg="검증 상품 v1", timeout=timeout)
        return ms_since(t0)
    except Exception:
        return None


def numbers_run(browser):
    base = "galn=4&galm=1&pastver=1"
    q1, q2 = base, base + "&linkv=2"      # q1: the link kept by the stub (same as on the last visit); q2: renewed links
    out = {}
    ctx = new_ctx(browser)

    def visit(label, query, delay=600, offline=False):
        p = ctx.new_page(); throttle(ctx, p)
        t0 = time.perf_counter(); p.goto(BASE + "?delay=%d&" % delay + query, wait_until="domcontentloaded")
        try:
            wait_list(p, timeout=20000); out[label + ": month"] = ms_since(t0)
        except Exception:
            out[label + ": month"] = None
        out[label + ": last month"] = timed_last_month(p)
        t0 = time.perf_counter()
        try:
            open_gallery(p, 4, timeout=20000); out[label + ": gallery"] = ms_since(t0)
        except Exception:
            out[label + ": gallery"] = None
        p.close()

    # first visit (nothing kept), then a revisit with the same links, a revisit with renewed links, then offline
    visit("first visit", q1)
    visit("revisit", q1)
    visit("new links", q2)
    go_offline(ctx)
    visit("offline", q2, delay=600)
    ctx.close()
    return out


def numbers(browser, runs=3):
    rows = [numbers_run(browser) for _ in range(runs)]
    keys = list(rows[0].keys())
    med = {k: (round(statistics.median([r[k] for r in rows if r[k] is not None])) if all(r[k] is not None for r in rows) else None) for k in keys}
    print("load times in ms, median of %d runs (stub answers after 600 ms; throttled 4G for the page and pictures)" % runs)
    for k in keys:
        print("  %-22s %s" % (k, med[k] if med[k] is not None else "never (timeout)"))
    print(json.dumps({"runs": rows, "median": med}, ensure_ascii=False))
    return med


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "cases"
    part = sys.argv[2] if len(sys.argv) > 2 else "1/1"            # cases i/n: the i-th of n parts (they can run side by side)
    i, n = (int(x) for x in part.split("/"))
    chunk = CASES[(i - 1) * len(CASES) // n: i * len(CASES) // n]
    with sync_playwright() as p:
        browser = launch(p)
        fails = 0
        if mode in ("cases", "all"):
            fails = run_cases(browser, chunk)
        if mode in ("numbers", "all"):
            numbers(browser)
        browser.close()
    SRV.shutdown()
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
