"""PDFs in 사진첩, in a real (headless) Chrome against the page stub: upload (page count, refusals), the tile badge, the
viewer's pages and 저장. The PDFs are written here. pdf.js comes from its CDN, so this needs the internet, playwright
and Chrome.

    python tests/gallery_pdf_test.py [screenshot dir]
"""
import functools, hashlib, http.server, json, os, struct, subprocess, sys, tempfile, threading, zlib
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = tempfile.mkdtemp(prefix="galpdf-")
SHOTS = sys.argv[1] if len(sys.argv) > 1 else ""
subprocess.run([sys.executable, os.path.join(ROOT, "tests", "page-stub.py"), os.path.join(ROOT, "apps-script", "Index.html"),
                os.path.join(OUT, "index.html")], check=True)
D4, E5 = "d4" * 16, "e5" * 16
COLORS = [(220, 30, 30), (30, 170, 30), (30, 30, 220)]   # page 1, 2, 3


def png(w, h, color):
    rows = b"".join(b"\0" + bytes(color) * w for _ in range(h))
    def chunk(k, v): return struct.pack(">I", len(v)) + k + v + struct.pack(">I", zlib.crc32(k + v))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def rc4(key, data):
    s, j = list(range(256)), 0
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) % 256
        s[i], s[j] = s[j], s[i]
    i, j, out = 0, 0, bytearray()
    for c in data:
        i = (i + 1) % 256
        j = (j + s[i]) % 256
        s[i], s[j] = s[j], s[i]
        out.append(c ^ s[(s[i] + s[j]) % 256])
    return bytes(out)


def pdf(pages, password=""):
    """A PDF of 200 x 300 pt pages, each filled with its own colour; with a password it is locked (the standard 40-bit way)."""
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Count %d /Kids [%s] >>" % (pages, b" ".join(b"%d 0 R" % (3 + 2 * i) for i in range(pages)))]
    for i in range(pages):
        ink = b"%.3f %.3f %.3f rg 0 0 200 300 re f" % tuple(v / 255 for v in COLORS[i % 3])
        objs.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents %d 0 R >>" % (4 + 2 * i))
        objs.append(b"<< /Length %d >>\nstream\n%s\nendstream" % (len(ink), ink))
    extra = b""
    if password:
        pad = bytes.fromhex("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a")
        user, fid = (password.encode() + pad)[:32], hashlib.md5(b"chwisik-test").digest()
        o = rc4(hashlib.md5(user).digest()[:5], user)
        u = rc4(hashlib.md5(user + o + struct.pack("<i", -4) + fid).digest()[:5], pad)
        objs.append(b"<< /Filter /Standard /V 1 /R 2 /O <%s> /U <%s> /P -4 >>" % (o.hex().encode(), u.hex().encode()))
        extra = b" /Encrypt %d 0 R /ID [<%s> <%s>]" % (len(objs), fid.hex().encode(), fid.hex().encode())
    out, at = bytearray(b"%PDF-1.4\n"), []
    for n, body in enumerate(objs, 1):
        at.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (n, body)
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1) + b"".join(b"%010d 00000 n \n" % p for p in at)
    out += b"trailer\n<< /Size %d /Root 1 0 R%s >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, extra, xref)
    return bytes(out)


for pid, n in ((D4, 3), (E5, 1)):
    d = os.path.join(OUT, "photo", "25377", pid)
    os.makedirs(d, exist_ok=True)
    for kind, data in (("t", png(320, 480, COLORS[0])), ("m", png(600, 900, COLORS[0])), ("f", pdf(n))):
        with open(os.path.join(d, kind), "wb") as f:
            f.write(data)

ASKED = []   # (id, kind) of every picture-file download
REFUSE = []  # ids whose file is refused once with 403 (an expired link)


class Server(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        part = self.path.split("?")[0].split("/")
        if len(part) == 5 and part[1] == "photo":
            ASKED.append((part[3], part[4]))
            if part[4] == "f" and part[3] in REFUSE:
                REFUSE.remove(part[3])
                return self.send_error(403)
        return super().do_GET()


SRV = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Server, directory=OUT))
threading.Thread(target=SRV.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/index.html?delay=100" % SRV.server_address[1]
BAD, DONE = [], [0]


def ok(name, cond, extra=""):
    DONE[0] += 1
    print(("ok   " if cond else "FAIL ") + name + ("" if cond else "  " + repr(extra)))
    if not cond:
        BAD.append(name)


def open_page(browser, touch=True, query=""):
    del ASKED[:]
    ctx = browser.new_context(viewport={"width": 360, "height": 740} if touch else {"width": 1280, "height": 800},
                              has_touch=touch, is_mobile=touch, locale="ko-KR", service_workers="block", accept_downloads=True)
    seed = {"chwisik.dev": "g:staff@gmail.com:" + "s" * 32, "chwisik.store": "25377", "chwisik.me": "김성휘"}
    ctx.add_init_script("var seed = %s; for (var k in seed) localStorage.setItem(k, seed[k]);" % json.dumps(seed))
    page = ctx.new_page()
    page.errors, page.cdn = [], []
    page.on("request", lambda r: page.cdn.append(r.url) if "pdfjs-dist" in r.url else None)
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.goto(BASE + query)
    page.wait_for_timeout(600)
    page.click("#galBtn")
    page.wait_for_selector("#galGrid .gtile[data-id]")
    page.wait_for_timeout(300)
    return page


def pick(page, name, data, mime="application/pdf"):
    page.set_input_files("#galFile", files=[{"name": name, "mimeType": mime, "buffer": data}])


def wait(page, js, ms=20000):
    try:
        page.wait_for_function(js, timeout=ms)
        return True
    except Exception:
        return False


def colour(page):
    """Which page the viewer shows, by the colour in the middle of #gvImg (1, 2, 3; 0 = none of them)."""
    rgb = page.evaluate("""() => { var i = document.getElementById('gvImg'); if (!i.naturalWidth) return null;
      var c = document.createElement('canvas'); c.width = c.height = 1;
      c.getContext('2d').drawImage(i, i.naturalWidth / 2, i.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
      return Array.from(c.getContext('2d').getImageData(0, 0, 1, 1).data).slice(0, 3); }""")
    for n, want in enumerate(COLORS, 1):
        if rgb and all(abs(a - b) < 40 for a, b in zip(rgb, want)):
            return n
    return 0


def settle(page, n, ms=20000):
    """Wait until the viewer's picture is page n (the first step loads pdf.js and the file)."""
    for _ in range(ms // 200):
        if colour(page) == n:
            return
        page.wait_for_timeout(200)


def uploads(page):
    return page.evaluate("() => window.STUB_UPS || []")


def narrow(page):
    return page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")


def main(browser):
    page = open_page(browser)
    accept = page.get_attribute("#galFile", "accept") or ""
    ok("the file picker offers PDFs", "application/pdf" in accept, accept)

    # upload: three pages, the type told by the name when the phone gives none worth reading
    pick(page, "위생교육.pdf", pdf(3), "application/octet-stream")
    sent = wait(page, "() => (window.STUB_UPS || []).length === 1")
    up = (uploads(page) or [{}])[0]
    ok("a 3-page PDF is sent with its page count, a thumbnail and a mid picture",
       sent and up.get("pg") == 3 and up.get("thumb", 0) > 0 and up.get("mid", 0) > 0 and up.get("t") == "위생교육", up)
    badge = wait(page, "() => [...document.querySelectorAll('#galGrid .gtile[data-id] .gbadge')].some(b => b.offsetParent && b.textContent.includes('PDF') && b.textContent.includes('3쪽'))")
    ok("its tile is badged PDF · 3쪽", badge, page.inner_text("#galGrid"))

    # refusals: each says why, sends nothing, and the next file still goes
    big = pdf(1) + b"%" + b"x" * (5 * 1024 * 1024)
    for name, data, words in (("깨진.pdf", b"%PDF-1.4\nnot a document at all", "열 수 없"),
                              ("빈.pdf", b"", ""),
                              ("암호.pdf", pdf(1, "secret"), "암호"),
                              ("큰.pdf", big, "너무 커")):
        before = len(uploads(page))
        pick(page, name, data)
        failed = wait(page, "() => !!document.querySelector('#galGrid .gtile.fail')", 45000)
        text = page.inner_text("#galGrid .gtile.fail") if failed else ""
        ok("%s is refused with a reason, nothing sent" % name, failed and words in text and len(uploads(page)) == before, [text, uploads(page)[before:]])
        if failed:
            page.click("#galGrid .gtile.fail button:has-text('빼기')")
    before = len(uploads(page))
    page.set_input_files("#galFile", files=[{"name": "깨진.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.4\nbroken"},
                                            {"name": "한장.pdf", "mimeType": "application/pdf", "buffer": pdf(1)}])
    went = wait(page, "() => (window.STUB_UPS || []).length === %d" % (before + 1), 45000)
    ok("a broken file does not hold up the next one", went and uploads(page)[-1].get("pg") == 1, uploads(page)[before:])

    # an ordinary photo still goes up as before
    before = len(uploads(page))
    pick(page, "라면 조리법.png", png(900, 1200, (10, 120, 200)), "image/png")
    went = wait(page, "() => (window.STUB_UPS || []).length === %d" % (before + 1))
    photo = uploads(page)[-1] if went else {}
    ok("a photo upload has no page count", went and "pg" not in photo and photo.get("w") == 900, photo)
    ok("no page errors and no sideways scroll after the uploads", not page.errors and narrow(page), page.errors)
    if SHOTS:
        page.screenshot(path=os.path.join(SHOTS, "pdf-grid.png"))
    page.context.close()

    # pdf.js out of reach, then back; and a link that expired on the way
    page = open_page(browser, True, "&galpdf=1")
    block = lambda route: route.abort()
    page.context.route("**/*pdfjs-dist*/**", block)
    pick(page, "오프라인.pdf", pdf(2))
    failed = wait(page, "() => !!document.querySelector('#galGrid .gtile.fail')", 45000)
    text = page.inner_text("#galGrid .gtile.fail") if failed else ""
    ok("an upload without pdf.js says to check the connection", failed and "연결" in text, text)
    page.context.unroute("**/*pdfjs-dist*/**", block)
    if failed:
        page.click("#galGrid .gtile.fail button:has-text('다시')")
        ok("...and 다시 sends it", wait(page, "() => (window.STUB_UPS || []).length === 1", 45000) and uploads(page)[0].get("pg") == 2, uploads(page))
    page.context.close()
    page = open_page(browser, True, "&galpdf=1")
    page.context.route("**/*pdfjs-dist*/**", block)
    page.click('#galGrid .gtile[data-id="%s"]' % D4)
    if wait(page, "() => { var b = document.getElementById('gvPages'); return b && b.offsetParent; }"):
        REFUSE.append(D4)
        page.click("#gvPages button:has-text('다음 쪽')")
        told = wait(page, "() => document.getElementById('galView').innerText.includes('다시 시도')", 45000)
        ok("page 2 without pdf.js offers 다시 시도", told, page.inner_text("#galView"))
        page.context.unroute("**/*pdfjs-dist*/**", block)
        if told:
            page.click("#gvRetry")
            got = wait(page, "() => document.getElementById('gvImg').naturalWidth > 0", 45000)
            settle(page, 2)
            ok("...which shows page 2, past a 403 on the file", got and colour(page) == 2 and not REFUSE, [colour(page), ASKED])
    else:
        ok("page buttons show for the 3-page PDF", False)
    page.context.close()

    for touch in (True, False):
        where = "phone" if touch else "desktop"
        page = open_page(browser, touch, "&galpdf=1")
        ok(where + ": pdf.js is not loaded with the page or the list", not page.cdn, page.cdn)
        ok(where + ": the list badges both PDFs and no photo",
           page.locator("#galGrid .gbadge:visible").count() == 2, page.inner_text("#galGrid"))
        ok(where + ": nothing of a PDF's file is downloaded by the list", not [a for a in ASKED if a[1] == "f"], ASKED)

        page.click('#galGrid .gtile[data-id="%s"]' % E5)
        shown = wait(page, "() => document.getElementById('gvImg').naturalWidth > 0")
        page.wait_for_timeout(1500)
        ok(where + ": a one-page PDF shows its page, without page buttons", shown and colour(page) == 1 and not page.is_visible("#gvPages"), colour(page))
        ok(where + ": ...and does not download the file", (E5, "f") not in ASKED, ASKED)
        page.click("#gvX")

        page.click('#galGrid .gtile[data-id="%s"]' % D4)
        bar = wait(page, "() => { var b = document.getElementById('gvPages'); return b && b.offsetParent && b.textContent.includes('1 / 3쪽'); }")
        ok(where + ": a 3-page PDF opens on 1 / 3쪽", bar and colour(page) == 1, [bar, colour(page)])
        page.wait_for_timeout(1500)
        ok(where + ": page 1 needs neither pdf.js nor a file, the neighbour's included", not page.cdn and not [a for a in ASKED if a[1] == "f" and a[0] in (D4, E5)], [page.cdn, [a for a in ASKED if a[1] == "f"]])
        if bar:
            nxt, prv = page.locator("#gvPages button:has-text('다음 쪽')"), page.locator("#gvPages button:has-text('이전 쪽')")
            ok(where + ": 이전 쪽 is off on the first page", prv.is_disabled())
            for n in (2, 3):
                nxt.click()
                got = wait(page, "() => document.getElementById('gvPages').textContent.includes('%d / 3쪽')" % n)
                settle(page, n)
                ok(where + ": 다음 쪽 shows page %d" % n, got and colour(page) == n, [got, colour(page)])
            ok(where + ": 다음 쪽 is off on the last page", nxt.is_disabled())
            if SHOTS:
                page.screenshot(path=os.path.join(SHOTS, "pdf-view-%s.png" % where))
            prv.click()
            settle(page, 2)
            ok(where + ": 이전 쪽 goes back", colour(page) == 2, colour(page))
        ok(where + ": the viewer stays inside the screen", narrow(page))
        ok(where + ": 저장 is on", page.is_enabled("#gvSave"))
        try:
            with page.expect_download(timeout=8000) as dl:
                page.click("#gvSave")
            name = dl.value.suggested_filename
        except Exception as e:
            name = str(e).split("\n")[0]
        ok(where + ": 저장 gives a .pdf", name.endswith(".pdf"), name)
        page.click("#gvX")
        page.click('#galGrid .gtile[data-id="%s"]' % ("a1" * 16))
        shown = wait(page, "() => document.getElementById('gvImg').naturalWidth === 900")
        ok(where + ": a photo opened afterwards shows whole, without page buttons", shown and not page.is_visible("#gvPages"))
        ok(where + ": no page errors", not page.errors, page.errors)
        page.context.close()


with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome")
    try:
        main(browser)
    finally:
        browser.close()
        SRV.shutdown()
print("%d of %d FAILED" % (len(BAD), DONE[0]) if BAD else "ALL %d PASSED" % DONE[0])
sys.exit(1 if BAD else 0)
