"""사진첩 drag-to-reorder in a real (headless) Chrome against the page stub: real mouse input at 1280 px and real
touch input (CDP Input.dispatchTouchEvent) at 360 x 740. Needs playwright and Chrome.

    python tests/gallery_drag_test.py
"""
import functools, http.server, json, os, subprocess, sys, tempfile, threading, time
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = tempfile.mkdtemp(prefix="galdrag-")
subprocess.run([sys.executable, os.path.join(ROOT, "tests", "page-stub.py"), os.path.join(ROOT, "apps-script", "Index.html"),
                os.path.join(OUT, "index.html")], check=True)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


SRV = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=OUT))
threading.Thread(target=SRV.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/index.html?delay=150" % SRV.server_address[1]
A1, B2, C3 = "a1" * 16, "b2" * 16, "c3" * 16
BAD, DONE = [], [0]


def ok(name, cond, extra=""):
    DONE[0] += 1
    print(("ok   " if cond else "FAIL ") + name + ("" if cond else "  " + repr(extra)))
    if not cond:
        BAD.append(name)


def many(n):
    """n photos for 둘리점 (the three drawn pictures, then ids without a file: a blank tile is fine here)."""
    base = [{"id": i, "t": "p%d" % k, "by": "김성휘", "at": "2026-01-01 00:00"} for k, i in enumerate((A1, B2, C3))]
    return base + [{"id": "%032x" % k, "t": "p%d" % k, "by": "김성휘", "at": "2026-01-01 00:00"} for k in range(3, n)]


def open_page(browser, touch, query="", photos=None, me="김성휘"):
    ctx = browser.new_context(viewport={"width": 360, "height": 740} if touch else {"width": 1280, "height": 800},
                              has_touch=touch, is_mobile=touch, locale="ko-KR", service_workers="block")
    seed = {"chwisik.dev": "g:staff@gmail.com:" + "s" * 32, "chwisik.store": "25377"}
    if me:
        seed["chwisik.me"] = me
    ctx.add_init_script("""if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1');
      var seed = %s; for (var k in seed) localStorage.setItem(k, seed[k]);
      var ph = %s; if (ph) sessionStorage.setItem('stubPH', JSON.stringify({ '25377': ph })); }"""
                        % (json.dumps(seed), json.dumps(photos)))
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.goto(BASE + query)
    open_gal(page)
    return ctx, page


def open_gal(page):
    page.wait_for_timeout(600)
    if page.locator("#picker").is_visible():   # a new phone is asked for a name first; put that away to get at the gallery
        page.evaluate("() => { document.querySelector('#picker').hidden = true; }")
    page.click("#galBtn")
    page.wait_for_selector("#galGrid .gtile[data-id]")
    page.wait_for_timeout(400)


def order(page):
    """Ids as they are on screen (row by row), not as they are in the DOM."""
    return page.evaluate("""() => [...document.querySelectorAll('#galGrid .gtile[data-id]')]
      .map(e => [e.getBoundingClientRect(), e.dataset.id]).sort((a, b) => (a[0].top - b[0].top) || (a[0].left - b[0].left)).map(x => x[1])""")


def mid(page, pid):
    b = page.locator('#galGrid .gtile[data-id="%s"] .gpic' % pid).bounding_box()
    return b["x"] + b["width"] / 2, b["y"] + b["height"] / 2


def moves(page):
    return page.evaluate("() => window.STUB_CALLS.filter(c => /movePhoto/.test(c)).length")


def viewer(page):
    return page.locator("#galView").is_visible()


def mouse_drag(page, src, dst, drop=True, settle=600):
    x, y = mid(page, src)
    tx, ty = mid(page, dst)
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move((x + tx) / 2, (y + ty) / 2, steps=6)
    page.mouse.move(tx, ty, steps=6)
    if drop:
        page.mouse.up()
        page.wait_for_timeout(settle)


class Finger:
    def __init__(self, page):
        self.cdp = page.context.new_cdp_session(page)
        self.page = page

    def send(self, kind, *pts):
        self.cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": x, "y": y, "id": i} for i, x, y in pts]})

    def glide(self, a, b, steps=10, wait=16):
        for s in range(1, steps + 1):
            self.send("touchMove", (0, a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps))
            self.page.wait_for_timeout(wait)

    def tap(self, p):
        self.send("touchStart", (0, *p))
        self.page.wait_for_timeout(40)
        self.send("touchEnd")

    def hold_drag(self, a, b, drop=True):
        self.send("touchStart", (0, *a))
        self.page.wait_for_timeout(550)
        self.glide(a, b)
        if drop:
            self.send("touchEnd")
            self.page.wait_for_timeout(600)


def wide(page):
    return page.evaluate("() => [document.documentElement.scrollWidth, document.querySelector('#gal .card').scrollWidth, document.querySelector('#gal .card').clientWidth, innerWidth]")


def scroll_top(page):
    return page.evaluate("() => document.querySelector('#gal .card').scrollTop")


def mouse_tests(browser):
    ctx, p = open_page(browser, False)
    ok("mouse: start order", order(p) == [A1, B2, C3], order(p))
    ok("mouse: hint says 끌면", "끌면" in p.inner_text("#galHint") and "꾹" not in p.inner_text("#galHint"), p.inner_text("#galHint"))
    mouse_drag(p, A1, C3)
    ok("mouse: drag first onto last", order(p) == [B2, C3, A1], order(p))
    ok("mouse: one save", moves(p) == 1, moves(p))
    ok("mouse: no viewer after a drag", not viewer(p))
    ok("mouse: nothing left over", p.locator(".gghost, .gtile.lifted, #gal.moving").count() == 0
       and p.evaluate("() => [...document.querySelectorAll('#galGrid .gtile')].every(e => !e.style.order)"))
    p.click("#galGrid .gtile[data-id='%s']" % B2)
    ok("mouse: the next click opens the viewer", viewer(p))
    ok("viewer: position follows the new order", p.inner_text("#gvPos").replace(" ", "") == "1/3", p.inner_text("#gvPos"))
    p.click("#gvNext")
    ok("viewer: ‹ › follows the new order", p.inner_text("#gvTitle") != "" and p.inner_text("#gvPos").replace(" ", "") == "2/3", p.inner_text("#gvPos"))
    p.click("#gvX")
    p.click("#galX")
    open_gal(p)
    ok("mouse: order kept after closing and opening", order(p) == [B2, C3, A1], order(p))
    p.reload()
    open_gal(p)
    ok("mouse: order kept after a reload", order(p) == [B2, C3, A1], order(p))

    mouse_drag(p, A1, B2)
    ok("mouse: drag last to first", order(p) == [A1, B2, C3], order(p))
    p.click("#snack button")
    p.wait_for_timeout(600)
    ok("undo: 되돌리기 puts it back", order(p) == [B2, C3, A1], order(p))

    n = moves(p)
    mouse_drag(p, B2, A1, drop=False)
    p.keyboard.press("Escape")
    p.mouse.up()
    p.wait_for_timeout(400)
    ok("Esc: cancels the drag, sheet stays, nothing saved", order(p) == [B2, C3, A1] and p.locator("#gal").is_visible() and moves(p) == n and not viewer(p), [order(p), moves(p)])
    p.click("#galGrid .gtile[data-id='%s']" % B2)
    ok("Esc: a click still works after it", viewer(p))
    p.click("#gvX")

    x, y = mid(p, B2)
    p.mouse.move(x, y)
    p.mouse.down()
    p.mouse.move(x + 3, y + 3)
    p.mouse.up()
    p.wait_for_timeout(200)
    ok("mouse: a 3 px wobble is still a click", viewer(p) and moves(p) == n)
    p.click("#gvX")

    p.click("#galGrid .gtile[data-id='%s']" % B2)
    st = p.locator("#gvStage")
    sb = st.bounding_box()
    p.mouse.move(sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] / 2)
    p.mouse.wheel(0, -200)
    p.wait_for_timeout(300)
    ok("viewer: wheel zooms", "zoom" in st.get_attribute("class"))
    p.mouse.wheel(0, 2000)
    p.wait_for_timeout(300)
    ok("viewer: wheel back to whole", "zoom" not in st.get_attribute("class"))
    p.mouse.click(sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] / 2)
    p.wait_for_timeout(400)
    ok("viewer: one click zooms", "zoom" in st.get_attribute("class"))
    p.click("#gvX")

    mouse_drag(p, A1, B2, settle=0)
    mouse_drag(p, C3, A1, settle=1200)
    ok("two quick drags: both kept, in order", order(p) == [C3, A1, B2], order(p))
    p.reload()
    open_gal(p)
    ok("two quick drags: the server has the same order", order(p) == [C3, A1, B2], order(p))

    # a new upload comes first; delete and 되돌리기 keep the places
    png = open(os.path.join(OUT, "photo", "25377", A1, "f"), "rb").read()
    mouse_drag(p, B2, C3, drop=False)
    p.set_input_files("#galFile", {"name": "new.png", "mimeType": "image/png", "buffer": png})
    p.wait_for_function("() => window.STUB_CALLS.some(c => /upload/.test(c))", timeout=10000)
    p.wait_for_timeout(1500)
    ok("upload finishes under a drag: the drag goes on", p.locator(".gghost").count() == 1)
    p.mouse.up()
    p.wait_for_timeout(1200)
    got = order(p)
    new = [i for i in got if i not in (A1, B2, C3)]
    ok("upload during a drag: the new one is first, the move is kept", len(new) == 1 and got == [new[0], B2, C3, A1] if new else False, got)
    if new:
        mouse_drag(p, new[0], A1)
        ok("a fresh upload can be moved away from first", order(p) == [B2, C3, A1, new[0]], order(p))
        p.click("#galGrid .gtile[data-id='%s']" % C3)
        p.click("#gvDel")
        p.click("#cfYes")
        p.wait_for_timeout(700)
        if viewer(p):
            p.click("#gvX")
        ok("delete: the others keep their order", order(p) == [B2, A1, new[0]], order(p))
        p.click("#snack button")
        p.wait_for_timeout(700)
        ok("delete 되돌리기: back in its place", order(p) == [B2, C3, A1, new[0]], order(p))
    ok("mouse: no page errors", not p.errors, p.errors)
    ctx.close()

    ctx, p = open_page(browser, False, "&movefail=1")
    mouse_drag(p, A1, C3, settle=1200)
    ok("save fails: the order goes back", order(p) == [A1, B2, C3], order(p))
    ok("save fails: says so", "못했" in p.inner_text("#snack"), p.inner_text("#snack"))
    ctx.close()

    ctx, p = open_page(browser, False, me="")
    mouse_drag(p, A1, C3)
    ok("no name: nothing saved, order back, asks for a name", moves(p) == 0 and order(p) == [A1, B2, C3] and p.locator("#picker").is_visible(), [moves(p), order(p)])
    ctx.close()


def touch_tests(browser):
    ctx, p = open_page(browser, True, photos=many(33))
    f = Finger(p)
    start = order(p)
    ok("touch: 33 photos", len(start) == 33, len(start))
    ok("touch: hint says 꾹", "꾹" in p.inner_text("#galHint"), p.inner_text("#galHint"))
    w = wide(p)
    ok("touch: no sideways scroll at 360 px", w[0] <= w[3] and w[1] <= w[2], w)

    a, b = mid(p, start[4]), mid(p, start[1])
    f.send("touchStart", (0, *a))
    f.glide(a, (a[0], a[1] - 300), steps=8)
    f.send("touchEnd")
    p.wait_for_timeout(800)
    ok("touch: a quick swipe scrolls, no drag", scroll_top(p) > 50 and order(p) == start and moves(p) == 0 and not viewer(p), [scroll_top(p), moves(p)])
    p.evaluate("() => document.querySelector('#gal .card').scrollTop = 0")
    p.wait_for_timeout(300)

    f.tap(mid(p, start[0]))
    p.wait_for_timeout(500)
    ok("touch: a tap opens the viewer", viewer(p))
    st = p.locator("#gvStage")
    sb = st.bounding_box()
    c = (sb["x"] + sb["width"] / 2, sb["y"] + sb["height"] / 2)
    f.tap(c)
    p.wait_for_timeout(100)
    f.tap(c)
    p.wait_for_timeout(500)
    ok("viewer: double tap zooms", "zoom" in st.get_attribute("class"))
    p.wait_for_timeout(400)
    f.tap(c)
    p.wait_for_timeout(100)
    f.tap(c)
    p.wait_for_timeout(500)
    ok("viewer: double tap again is whole", "zoom" not in st.get_attribute("class"))
    f.send("touchStart", (0, c[0] - 30, c[1]), (1, c[0] + 30, c[1]))
    for s in range(1, 8):
        f.send("touchMove", (0, c[0] - 30 - 15 * s, c[1]), (1, c[0] + 30 + 15 * s, c[1]))
        p.wait_for_timeout(16)
    f.send("touchEnd")
    p.wait_for_timeout(400)
    ok("viewer: pinch zooms", "zoom" in st.get_attribute("class"))
    p.click("#gvX")
    p.wait_for_timeout(300)

    f.tap(mid(p, start[1]))
    p.wait_for_timeout(500)
    f.send("touchStart", (0, c[0] + 100, c[1]))
    f.glide((c[0] + 100, c[1]), (c[0] - 100, c[1]), steps=6)
    f.send("touchEnd")
    p.wait_for_timeout(500)
    ok("viewer: swipe goes to the next photo", p.inner_text("#gvPos").replace(" ", "").startswith("3/"), p.inner_text("#gvPos"))
    p.click("#gvX")
    p.wait_for_timeout(300)

    f.hold_drag(mid(p, start[0]), mid(p, start[4]))
    want = start[1:5] + [start[0]] + start[5:]
    ok("touch: hold then drag moves the photo", order(p) == want, order(p)[:6])
    ok("touch: saved once, no viewer, grid did not scroll", moves(p) == 1 and not viewer(p) and scroll_top(p) == 0, [moves(p), viewer(p), scroll_top(p)])
    ok("touch: nothing left over", p.locator(".gghost, .gtile.lifted, #gal.moving").count() == 0)
    f.tap(mid(p, want[0]))
    p.wait_for_timeout(500)
    ok("touch: the next tap opens the viewer", viewer(p))
    p.click("#gvX")
    p.wait_for_timeout(300)

    x, y = mid(p, want[2])
    f.send("touchStart", (0, x, y))
    p.wait_for_timeout(120)
    f.send("touchStart", (0, x, y), (1, x + 90, y))
    p.wait_for_timeout(500)
    lifted = p.locator(".gtile.lifted").count()
    f.send("touchEnd")
    p.wait_for_timeout(500)
    ok("touch: a second finger before the lift = no drag", lifted == 0 and order(p) == want and moves(p) == 1, [lifted, moves(p)])
    if viewer(p):
        p.click("#gvX")

    a = mid(p, want[1])
    bottom = (a[0], 735)
    f.hold_drag(a, bottom, drop=False)
    for k in range(120):
        f.send("touchMove", (0, bottom[0] + (k % 2), bottom[1]))
        p.wait_for_timeout(30)
    s = scroll_top(p)
    f.send("touchEnd")
    p.wait_for_timeout(700)
    after = order(p)
    ok("touch: the sheet scrolls at the bottom edge", s > 200, s)
    ok("touch: dropped far down after edge scrolling", after.index(want[1]) > 15, after.index(want[1]))
    ok("touch: every photo still there, once", sorted(after) == sorted(want), len(after))
    p.reload()
    open_gal(p)
    ok("touch: order kept after a reload", order(p) == after, order(p)[:6])
    w = wide(p)
    ok("touch: no sideways scroll after it all", w[0] <= w[3] and w[1] <= w[2], w)

    f = Finger(p)
    a = mid(p, after[0])
    f.hold_drag(a, mid(p, after[2]), drop=False)
    f.send("touchCancel")
    p.wait_for_timeout(500)
    ok("touch: a cancelled touch saves nothing", order(p) == after and moves(p) == 0 and p.locator(".gghost").count() == 0, moves(p))
    ok("touch: no page errors", not p.errors, p.errors)
    ctx.close()


with sync_playwright() as pw:
    br = pw.chromium.launch(channel="chrome", headless=True)
    mouse_tests(br)
    touch_tests(br)
    br.close()
SRV.shutdown()
print("%d checks, %d failed" % (DONE[0], len(BAD)))
sys.exit(1 if BAD else 0)
