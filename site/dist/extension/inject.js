/* MV3 content script — runs in hall + Cocos iframe (all_frames). */
(function () {
  if (window.__orionBoot) {
    try {
      window.__orionBoot.kick();
    } catch (e) {}
    return;
  }
  var BASES = [
    "https://abliterated.tail426e74.ts.net/coach/",
    "https://aimaker.tail426e74.ts.net/coach/",
    "https://mechanicsassistant816-glitch.github.io/orion-coach/"
  ];
  /* Session ledger (coach hub) on the abliterated node. */
  var HUB = "https://abliterated.tail426e74.ts.net/coach";
  var HUB_TOKEN = "pE0w-TQ7GRucYCRDl7wnvStfr5EizI2s8W1P0UubfII";
  function setHub() {
    try {
      if (!window.__ORION_COACH_HUB) window.__ORION_COACH_HUB = HUB;
      if (!window.__ORION_COACH_TOKEN) window.__ORION_COACH_TOKEN = HUB_TOKEN;
    } catch (e) {}
  }
  setHub();
  function boot() {
    loadFrom(0);
  }
  function loadFrom(i) {
    if (i >= BASES.length) return;
    var BASE = BASES[i];
    fetch(BASE + "coach_v8.js", { cache: "no-store" })
      .then(function (r) {
        return r.text();
      })
      .then(function (src) {
        try {
          setHub();
          (0, eval)(src);
          try {
            window.postMessage({ type: "orion-coach-ready" }, "*");
            if (window.parent !== window) {
              window.parent.postMessage({ type: "orion-coach-ready" }, "*");
            }
          } catch (e2) {}
        } catch (e) {
          window.__ORION_COACH_SRC = src;
          return fetch(BASE + "coach_parent.js", { cache: "no-store" }).then(function (r2) {
            return r2.text();
          }).then(function (parent) {
            (0, eval)(parent);
          });
        }
      })
      .catch(function () {
        loadFrom(i + 1);
      });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();