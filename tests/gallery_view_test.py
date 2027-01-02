"""사진첩 viewer while a picture is on its way, in a real (headless) Chrome against the page stub: the server here holds,
refuses or never answers the picture downloads. Touch at 360 x 740 and mouse at 1280 x 800. Needs playwright and Chrome.

    python tests/gallery_view_test.py [screenshot dir]
"""
import functools, http.server, json, os, struct, subprocess, sys, tempfile, threading, zlib
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = tempfile.mkdtemp(prefix="galview-")
SHOTS = sys.argv[1] if len(sys.argv) > 1 else ""
subprocess.run([sys.executable, os.path.join(ROOT, "tests", "page-stub.py"), os.path.join(ROOT, "apps-script", "Index.html"),
                os.path.join(OUT, "index.html")], check=True)
A1, B2, C3 = "a1" * 16, "b2" * 16, "c3" * 16


def png(w, h):
    rows = b"".join(b"\0" + bytes((90, 120, 200)) * w for _ in range(h))
    def chunk(k, v): return struct.pack(">I", len(v)) + k + v + struct.pack(">I", zlib.crc32(k + v))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


for pid in (A1, B2, C3):   # the mid picture is half the size, so the test can tell which one is on screen
    with open(os.path.join(OUT, "photo", "25377", pid, "m"), "wb") as f:
        f.write(png(450, 600))

MODE = {}     # (id, kind) -> "hold" (half the bytes, then waits for GATE) | "hang" (no answer) | "junk" (200, not a picture) | an HTTP status
ASKED = []    # (id, kind) of every m / f download, in order
GATE = threading.Event()


class Server(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        part = self.path.split("?")[0].split("/")
        if len(part) != 5 or part[1] != "photo" or (part[4] == "t" and (part[3], "t") not in MODE):
            return super().do_GET()
        key = (part[3], part[4])
        if part[4] != "t":
            ASKED.append(key)
        mode = MODE.get(key)
        try:
            if mode == "hang":
                GATE.wait(30)
                return
            if isinstance(mode, int):
                self.send_response(mode)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            with open(os.path.join(OUT, *part[1:]), "rb") as f:
                data = f.read()
            if mode == "junk":
                data = b"<html>not a picture</html>"
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if mode == "hold":
                self.wfile.write(data[:len(data) // 2])
                GATE.wait(30)
                data = data[len(data) // 2:]
            self.wfile.write(data)
        except (ConnectionError, OSError):
            pass


SRV = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Server, directory=OUT))
threading.Thread(target=SRV.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/index.html?delay=100" % SRV.server_address[1]
BAD, DONE = [], [0]


def ok(name, cond, extra=""):
    DONE[0] += 1
    print(("ok   " if cond else "FAIL ") + name + ("" if cond else "  " + repr(extra)))
    if not cond:
        BAD.append(name)


def release():
    """Let the held downloads finish; later ones are normal again."""
    global GATE
    MODE.clear()
    old, GATE = GATE, threading.Event()
    old.set()


def open_page(browser, touch, query="", modes=None, clock=False):
    release()
    del ASKED[:]
    MODE.update(modes or {})
    ctx = browser.new_context(viewport={"width": 360, "height": 740} if touch else {"width": 1280, "height": 800},
                              has_touch=touch, is_mobile=touch, locale="ko-KR", service_workers="block")
    seed = {"chwisik.dev": "g:staff@gmail.com:" + "s" * 32, "chwisik.store": "25377", "chwisik.me": "김성휘"}
    ctx.add_init_script("var seed = %s; for (var k in seed) localStorage.setItem(k, seed[k]);" % json.dumps(seed))
    page = ctx.new_page()
    page.errors, page.failed = [], []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.on("requestfailed", lambda r: page.failed.append(r.url))
    if clock:
        page.clock.install()
    page.goto(BASE + query)
    page.wait_for_timeout(600)
    page.click("#galBtn")
    page.wait_for_selector("#galGrid .gtile[data-id]")
    page.wait_for_timeout(300)
    # remember whether the pill was ever on screen
    page.evaluate("""() => { window.PILL = 0; new MutationObserver(() => { if (!document.querySelector('#gvLoad').hidden) window.PILL++; })
      .observe(document.querySelector('#gvLoad'), { attributes: true, attributeFilter: ['hidden'] }); }""")
    page.touch = touch
    return ctx, page


def press(page, sel):
    page.tap(sel) if page.touch else page.click(sel)


def open_photo(page, pid):
    press(page, '#galGrid .gtile[data-id="%s"]' % pid)


def view(page):
    return page.evaluate("""() => { const i = document.querySelector('#gvImg'), l = document.querySelector('#gvLoad');
      return { soft: i.classList.contains('soft'), blur: getComputedStyle(i).filter, blob: (i.getAttribute('src') || '').startsWith('blob:'),
        src: i.getAttribute('src') || '', w: i.naturalWidth, zoom: i.style.transform, pill: !l.hidden, text: l.hidden ? '' : l.innerText.replace(/\\s+/g, ' ').trim(),
        retry: !l.hidden && !document.querySelector('#gvRetry').hidden, save: !document.querySelector('#gvSave').disabled }; }""")


def until(page, js, timeout=6000):
    try:
        page.wait_for_function(js, timeout=timeout)
        return True
    except Exception:
        return False


SHARP = "() => { const i = document.querySelector('#gvImg'); return i.src.startsWith('blob:') && i.complete && i.naturalWidth === %d; }"


def shot(page, name):
    if SHOTS:
        page.screenshot(path=os.path.join(SHOTS, name + ".png"))


def lit(page):
    """Brightest of three screen pixels in the upper middle of the stage: 0 = nothing is painted there."""
    st, best = page.locator("#gvStage").bounding_box(), 0
    for f in (.2, .25, .3):
        d = page.screenshot(clip={"x": st["x"] + st["width"] / 2, "y": st["y"] + st["height"] * f, "width": 1, "height": 1}, scale="css")
        at, idat = 8, b""
        while at < len(d):   # the PNG's chunks: the pixel data may be split over several
            n = struct.unpack(">I", d[at:at + 4])[0]
            if d[at + 4:at + 8] == b"IDAT":
                idat += d[at + 8:at + 8 + n]
            at += n + 12
        raw = zlib.decompress(idat)
        best = max(best, max(raw[1:4]))
    return best


def inside(page):
    b = page.locator("#gvLoad").bounding_box()
    return b and b["x"] >= 0 and b["x"] + b["width"] <= page.viewport_size["width"], b


def run(browser, touch):
    tag = "phone" if touch else "pc"

    # slow original, no mid picture
    ctx, p = open_page(browser, touch, modes={(A1, "f"): "hold"})
    open_photo(p, A1)
    v = view(p)
    ok(tag + " slow: the small picture at once, blurred", v["soft"] and "blur" in v["blur"] and ("/t?" in v["src"] or v["src"].startswith("blob:")), v)   # blob: = the kept thumbnail (IndexedDB)
    p.wait_for_timeout(500)
    v = view(p)
    ok(tag + " slow: pill with spinner text and percent", v["pill"] and "선명한 사진 불러오는 중" in v["text"] and "%" in v["text"] and not v["retry"], v)
    ok(tag + " slow: 저장 waits for the original", not v["save"], v)
    ok(tag + " slow: the pill fits the screen", *inside(p))
    ok(tag + " slow: neighbours are not asked yet", (B2, "f") not in ASKED, ASKED)
    shot(p, tag + "-loading")
    release()
    ok(tag + " slow: the original arrives", until(p, SHARP % 900), view(p))
    v = view(p)
    ok(tag + " slow: sharp, no pill, 저장 on", not v["soft"] and not v["pill"] and v["save"], v)
    p.wait_for_timeout(500)
    ok(tag + " slow: the neighbour is fetched afterwards", (B2, "f") in ASKED, ASKED)
    p.evaluate("() => { window.PILL = 0; }")
    press(p, "#gvNext")
    p.wait_for_timeout(300)
    v = view(p)
    ok(tag + " kept picture: no pill at all", v["blob"] and not v["soft"] and p.evaluate("window.PILL") == 0, [v, p.evaluate("window.PILL")])
    ok(tag + " slow: no page errors", not p.errors, p.errors)
    ctx.close()

    # a late answer for A never lands on B; closing gives the download up
    ctx, p = open_page(browser, touch, modes={(A1, "f"): "hold"})
    open_photo(p, A1)
    p.wait_for_timeout(400)
    press(p, "#gvNext")
    ok(tag + " step: B loads while A is still held", until(p, SHARP % 900), view(p))
    b_src = view(p)["src"]
    ok(tag + " step: A's download was given up", any("/%s/f" % A1 in u for u in p.failed), p.failed)
    release()
    p.wait_for_timeout(400)
    v = view(p)
    ok(tag + " step: B stays on screen, no pill", v["src"] == b_src and not v["pill"] and p.inner_text("#gvPos").replace(" ", "") == "2/3", v)
    ctx.close()

    # closing while C3's original is still on its way gives the download up. A fresh page: B2's
    # neighbour step would have kept C3's original in IndexedDB before a hold could be set on it.
    ctx, p = open_page(browser, touch, modes={(C3, "f"): "hold"})
    open_photo(p, C3)
    p.wait_for_timeout(400)
    press(p, "#gvX")
    p.wait_for_timeout(400)
    ok(tag + " close: the download is aborted", any("/%s/f" % C3 in u for u in p.failed), p.failed)
    ok(tag + " close: pill gone, no page errors", not view(p)["pill"] and not p.errors, [view(p), p.errors])
    ctx.close()

    # mid picture first, then the original without moving the zoom
    ctx, p = open_page(browser, touch, "&galm=1", modes={(A1, "f"): "hold"})
    open_photo(p, A1)
    ok(tag + " mid: readable picture shows", until(p, SHARP % 450), view(p))
    v = view(p)
    ok(tag + " mid: not blurred, no pill, 저장 waits", not v["soft"] and not v["pill"] and not v["save"], v)
    p.wait_for_timeout(500)   # the original's request is on its way
    ok(tag + " mid: asked before the original", (A1, "f") in ASKED and ASKED.index((A1, "m")) < ASKED.index((A1, "f")), ASKED)
    ok(tag + " mid: neighbour preloads its mid, not its original", (B2, "m") in ASKED and (B2, "f") not in ASKED, ASKED)
    st = p.locator("#gvStage").bounding_box()
    centre = (st["x"] + st["width"] / 2, st["y"] + st["height"] / 2)
    if touch:
        p.touchscreen.tap(*centre)
        p.wait_for_timeout(100)
        p.touchscreen.tap(*centre)
    else:
        p.mouse.click(*centre)
    p.wait_for_timeout(500)
    zoomed = view(p)["zoom"]
    release()
    ok(tag + " mid: the original takes its place", until(p, SHARP % 900), view(p))
    p.wait_for_timeout(200)
    v = view(p)
    ok(tag + " mid: the zoom did not move", "scale" in zoomed and v["zoom"] == zoomed and v["save"], [zoomed, v["zoom"]])
    ok(tag + " mid: no page errors", not p.errors, p.errors)
    ctx.close()

    # a server error: retry without asking the list again
    ctx, p = open_page(browser, touch, modes={(A1, "f"): 500})
    open_photo(p, A1)
    ok(tag + " error: retry is offered", until(p, "() => !document.querySelector('#gvRetry').hidden && !document.querySelector('#gvLoad').hidden"), view(p))
    v = view(p)
    ok(tag + " error: says so, small picture stays blurred, 저장 by address", "사진을 못 불러왔어요" in v["text"] and v["soft"] and v["save"], v)
    ok(tag + " error: the pill fits the screen", *inside(p))
    p.wait_for_timeout(500)   # past the sheet's fade-in
    shot(p, tag + "-error")
    asked, lists = ASKED.count((A1, "f")), p.evaluate("window.STUB_CALLS.filter(c => /getPhotos/.test(c)).length")
    p.wait_for_timeout(500)
    ok(tag + " error: no retry loop", ASKED.count((A1, "f")) == asked, ASKED)
    MODE.clear()
    if touch:
        p.tap("#gvRetry")
    else:
        p.focus("#gvRetry")
        p.keyboard.press("Enter")
    ok(tag + " error: 다시 시도 loads it", until(p, SHARP % 900) and not view(p)["pill"], view(p))
    ok(tag + " error: same link, list not read again", p.evaluate("window.STUB_CALLS.filter(c => /getPhotos/.test(c)).length") == lists)
    ctx.close()

    # an expired link (403): the list is read again before the next try
    ctx, p = open_page(browser, touch, modes={(A1, "f"): 403})
    open_photo(p, A1)
    until(p, "() => !document.querySelector('#gvRetry').hidden && !document.querySelector('#gvLoad').hidden")
    lists = p.evaluate("window.STUB_CALLS.filter(c => /getPhotos/.test(c)).length")
    MODE.clear()
    press(p, "#gvRetry")
    ok(tag + " 403: loads after 다시 시도", until(p, SHARP % 900), view(p))
    ok(tag + " 403: read the list again for a fresh link", p.evaluate("window.STUB_CALLS.filter(c => /getPhotos/.test(c)).length") == lists + 1)
    ok(tag + " 403: no page errors", not p.errors, p.errors)
    ctx.close()

    # blur and pill stay until the sharp picture is on screen, not only downloaded
    for query, width in (("", 900), ("&galm=1", 450)):
        ctx, p = open_page(browser, touch, query)
        p.evaluate("""() => { const i = document.querySelector('#gvImg'); window.EARLY = [];
          new MutationObserver(() => { if (document.querySelector('#galView').hidden || i.classList.contains('soft')) return;
            if (!(i.complete && i.naturalWidth > 0 && i.src.startsWith('blob:'))) window.EARLY.push(i.src.slice(0, 40)); })
            .observe(i, { attributes: true, attributeFilter: ['class'] }); }""")
        open_photo(p, A1)
        ok(tag + " paint %d: arrives unblurred" % width, until(p, "() => !document.querySelector('#gvImg').classList.contains('soft')"), view(p))
        press(p, "#gvNext")
        p.wait_for_timeout(500)
        press(p, "#gvPrev")
        p.wait_for_timeout(500)
        ok(tag + " paint %d: never unblurred before it was drawn" % width, p.evaluate("window.EARLY") == [], p.evaluate("window.EARLY"))
        ctx.close()

    # the next picture's small one has not arrived: the last picture must not stand under its title
    ctx, p = open_page(browser, touch, modes={(B2, "t"): "hang", (B2, "f"): "hang"})
    open_photo(p, A1)
    until(p, SHARP % 900)
    p.wait_for_timeout(400)
    ok(tag + " the first picture is painted", lit(p) > 150, lit(p))
    press(p, "#gvNext")
    p.wait_for_timeout(500)
    v = view(p)
    ok(tag + " step to an unloaded picture: the last one is gone, the pill is there", lit(p) < 30 and v["pill"] and p.inner_text("#gvPos").replace(" ", "") == "2/3", [lit(p), v])
    shot(p, tag + "-unloaded")
    ctx.close()

    # stepping back after only the original failed: the good mid picture is kept
    ctx, p = open_page(browser, touch, "&galm=1", modes={(A1, "f"): 500})
    open_photo(p, A1)
    until(p, SHARP % 450)
    p.wait_for_timeout(300)
    press(p, "#gvNext")
    p.wait_for_timeout(500)
    press(p, "#gvPrev")
    p.evaluate("() => { window.PILL = 0; }")
    p.wait_for_timeout(500)
    v = view(p)
    ok(tag + " back: the mid is shown again, no blur, not asked again", v["w"] == 450 and not v["soft"] and not v["pill"] and ASKED.count((A1, "m")) == 1, [v, ASKED])
    ok(tag + " back: the original was tried again", ASKED.count((A1, "f")) == 2, ASKED)
    ctx.close()

    # a 200 answer that is no picture
    ctx, p = open_page(browser, touch, modes={(A1, "f"): "junk"})
    open_photo(p, A1)
    ok(tag + " junk: retry is offered", until(p, "() => !document.querySelector('#gvRetry').hidden && !document.querySelector('#gvLoad').hidden"), view(p))
    MODE.clear()
    press(p, "#gvRetry")
    ok(tag + " junk: 다시 시도 loads it", until(p, SHARP % 900) and not p.errors, [view(p), p.errors])
    ctx.close()

    # no byte for 20 s
    ctx, p = open_page(browser, touch, modes={(A1, "f"): "hang"}, clock=True)
    open_photo(p, A1)
    p.wait_for_timeout(600)
    ok(tag + " silence: still loading at first", view(p)["pill"] and not view(p)["retry"], view(p))
    p.clock.fast_forward(21000)
    ok(tag + " silence: retry after 20 s", until(p, "() => !document.querySelector('#gvRetry').hidden && !document.querySelector('#gvLoad').hidden"), view(p))
    ok(tag + " silence: no page errors", not p.errors, p.errors)
    ctx.close()
    release()


with sync_playwright() as pw:
    br = pw.chromium.launch(channel="chrome", headless=True)
    run(br, True)
    run(br, False)
    br.close()
release()
SRV.shutdown()
print("%d checks, %d failed" % (DONE[0], len(BAD)))
sys.exit(1 if BAD else 0)
