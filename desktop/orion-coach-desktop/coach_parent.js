/**
 * ORION coach parent installer — paste in the Chrome tab that OWNS the game
 * iframe (hall page), NOT inside the iframe.
 *
 * 1. Paste coach_v8.js (v9) into window.__ORION_COACH_SRC once (see deploy_coach.py).
 * 2. Paste this entire file into the parent console and press Enter.
 *
 * The watchdog re-injects whenever you re-enter a table and the iframe reloads.
 */
(function () {
  var root = window;
  if (root.__orionWatch) {
  return 'watchdog already running';
  }

  function findGameFrame() {
    var q = [root];
    var seen = 0;
    while (q.length && seen < 40) {
      var w = q.shift();
      seen++;
      try {
        if (w.cc && w.cc.director && w.__orionBoot) return { w: w, live: true };
        if (w.cc && w.cc.director) return { w: w, live: false };
      } catch (e) {}
      try {
        var fr = w.frames;
        for (var i = 0; i < fr.length; i++) q.push(fr[i]);
      } catch (e2) {}
    }
    var iframes = root.document.querySelectorAll('iframe');
    for (var j = 0; j < iframes.length; j++) {
      try {
        var fw = iframes[j].contentWindow;
        if (fw && fw.cc && fw.cc.director) return { w: fw, live: !!fw.__orionBoot };
      } catch (e3) {}
    }
    return null;
  }

  function inject() {
    var src = root.__ORION_COACH_SRC;
    if (!src || src.length < 200) return 'no __ORION_COACH_SRC — run deploy_coach.py first';
    var hit = findGameFrame();
    if (!hit) return 'no cocos iframe yet';
    if (hit.live) return 'coach alive';
    var fw = hit.w;
    try {
      fw.eval(src);
      return 'injected';
    } catch (e) {
      try {
        var doc = fw.document;
        var s = doc.createElement('script');
        s.textContent = src;
        (doc.head || doc.documentElement).appendChild(s);
        s.remove();
        return 'injected via script tag';
      } catch (e2) {
        return 'inject fail: ' + e2;
      }
    }
  }

  root.__orionInject = inject;
  root.__orionWatch = setInterval(function () {
    try { inject(); } catch (e) {}
  }, 1500);
  return inject();
})();