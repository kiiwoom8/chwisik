// app/www/sw.js against a small mock of the service worker API: node tests/sw.test.js (about 2 s).
// Opening the page: the network when it is quick, the stored copy when it is slow, broken or offline.
const fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert");
const src = fs.readFileSync(path.join(__dirname, "../app/www/sw.js"), "utf8");
const HOME = "https://x.test/chwisik/";
class Res {
  constructor(body, ok = true) { this.body = body; this.ok = ok; this.status = ok ? 200 : 503; }
  clone() { return new Res(this.body, this.ok); }
  static error() { return new Res("ERROR", false); }
}
function worker({ stored, net, after, breakStore }) {
  const on = {}, store = new Map(stored ? [[HOME, new Res(stored)]] : []), asked = [];
  const cache = { match: async (k) => store.get(k.url || k), put: async (k, r) => { store.set(k.url || k, r); }, addAll: async () => {} };
  const self = { addEventListener: (n, f) => { on[n] = f; }, registration: { scope: HOME }, skipWaiting() {}, clients: { claim() {} } };
  vm.runInNewContext(src, {
    self, location: new URL(HOME + "sw.js"), URL, Promise, setTimeout, Error, Response: Res,
    caches: { open: async () => { if (breakStore) throw new Error("no store"); return cache; }, keys: async () => [], delete: async () => true },
    fetch: (k, o) => { asked.push([k.url || k, o]); return new Promise((ok, no) => setTimeout(() => (net ? ok(net.clone()) : no(new Error("offline"))), after || 0)); },
  });
  return { store, asked, open: (url) => {
    let answer, behind = Promise.resolve();
    on.fetch({ request: { method: "GET", url }, respondWith: (p) => { answer = p; }, waitUntil: (p) => { behind = p; } });
    return { answer, behind };
  } };
}
async function timed(p) { const t = Date.now(); const r = await p; return [r && r.body, Date.now() - t]; }
(async () => {
  let n = 0; const ok = (c, what) => { assert(c, what); n++; };
  let w = worker({ stored: "old", net: new Res("new"), after: 50 }), o = w.open(HOME + "?store=a"), [b, ms] = await timed(o.answer);
  ok(b === "new" && ms < 300, "quick network: the new page");
  await o.behind; ok(w.store.get(HOME).body === "new", "and it is stored");
  ok(w.asked[0][0] === HOME && w.asked[0][1].cache === "no-cache", "asked past the browser cache, without the query");

  w = worker({ stored: "old", net: new Res("new"), after: 1200 }); o = w.open(HOME); [b, ms] = await timed(o.answer);
  ok(b === "old" && ms >= 350 && ms < 900, "slow network: the stored page after 0.4 s, was " + b + " " + ms);
  ok(w.store.get(HOME).body === "old", "the new one is not there yet");
  await o.behind; ok(w.store.get(HOME).body === "new", "the slow answer is stored for the next open");

  w = worker({ stored: "old", net: null }); o = w.open(HOME + "index.html"); [b] = await timed(o.answer); await o.behind;
  ok(b === "old", "offline: the stored page");
  w = worker({ stored: "old", net: new Res("x", false) }); o = w.open(HOME); [b] = await timed(o.answer); await o.behind;
  ok(b === "old" && w.store.get(HOME).body === "old", "a server error is neither shown nor stored");
  w = worker({ net: new Res("new"), after: 700 }); [b, ms] = await timed(w.open(HOME).answer);
  ok(b === "new" && ms >= 600, "nothing stored: waits for the network");
  w = worker({ net: null }); [b] = await timed(w.open(HOME).answer); ok(b === "ERROR", "nothing stored and offline: the browser's own error");
  w = worker({ net: new Res("new"), breakStore: true }); o = w.open(HOME); [b] = await timed(o.answer); await o.behind; ok(b === "new", "no cache storage: the network answer");
  ok(w.open(HOME + "login.html").answer === undefined, "login.html is left to the browser");
  console.log("sw: " + n + " checks passed");
})().catch((e) => { console.error(e.message); process.exit(1); });
