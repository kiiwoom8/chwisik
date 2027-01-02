/* Installable page only (not used inside the Android app). Keeps the loader files on the phone so the
   app opens offline; the data itself always comes from the API.
   - Opening the page (./ or index.html, any ?query): network first, revalidated past the browser's HTTP cache
     (GitHub Pages lets browsers keep files 10 min), so a new loader is used at once. The stored copy when offline,
     on an error, or when the network takes over 400 ms (until v5: 4 s, a blank screen on a slow phone line); the
     answer still comes in behind and is stored for the next open. Stored under one key (the scope), whatever
     ?store= / #move= the address had. (v2 was cache-first: a new loader showed only on the open after next.)
   - Other same-origin files: from the store, refreshed in the background. Everything else goes to the network.
   - login.html (Google sign-in) always from the network. (Until v4 every navigation got the page, so it would have
     opened the page instead of login.html.) */
var CACHE = "chwisik-v6", WAIT = 400;
var FILES = ["./", "page.html", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];
self.addEventListener("install", function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); })); self.skipWaiting(); });
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }));
  self.clients.claim();
});
self.addEventListener("fetch", function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  var home = self.registration.scope, path = u.origin + u.pathname;
  if (path === home + "login.html") return;
  if (path === home || path === home + "index.html") {
    var kept = caches.open(CACHE).then(function (c) { return c.match(home); }).catch(function () {});
    var put = null;
    var net = fetch(home, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      var copy = r.clone();
      put = caches.open(CACHE).then(function (c) { return c.put(home, copy); });
      return r;
    });
    // the page may already be open from the stored copy: stay awake until the new one is stored
    e.waitUntil(net.then(function () { return put; }).catch(function () {}));
    var slow = new Promise(function (ok) { setTimeout(ok, WAIT); }).then(function () { return kept; }).then(function (hit) { return hit || net; });
    e.respondWith(Promise.race([net, slow]).catch(function () {
      return kept.then(function (hit) { return hit || Response.error(); });
    }));
    return;
  }
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(e.request, { ignoreSearch: true }).then(function (hit) {
      var net = fetch(e.request).then(function (r) { if (r.ok) c.put(e.request, r.clone()); return r; })
        .catch(function () { return hit || Response.error(); });   // offline: the refresh in the background just fails
      return hit || net;
    });
  }));
});
