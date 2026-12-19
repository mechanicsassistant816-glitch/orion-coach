/* Proxied hall: coach only in game iframe — never hook hall login WebSocket. */
(function () {
  if (window.__ORION_COACH_ARMED) return;
  window.__ORION_COACH_ARMED = true;
  function base() {
    var s = document.currentScript;
    if (s && s.getAttribute("data-base")) return s.getAttribute("data-base");
    var m = document.querySelector('meta[name="orion-coach-base"]');
    if (m && m.content) return m.content;
    var p = location.pathname || "";
    var i = p.indexOf("/h/");
    if (i >= 0) return location.origin + p.slice(0, i + 1);
    return location.origin + "/coach/";
  }
  function inGame() {
    try { return !!(window.cc && window.cc.director); } catch (e) { return false; }
  }
  function arm(BASE) {
    if (inGame()) {
      return fetch(BASE + "coach_v8.js", { cache: "no-store", credentials: "same-origin" })
        .then(function (r) { return r.text(); })
        .then(function (src) { (0, eval)(src); });
    }
    window.__ORION_COACH_SRC = window.__ORION_COACH_SRC || "";
    return fetch(BASE + "coach_v8.js", { cache: "no-store", credentials: "same-origin" })
      .then(function (r) { return r.text(); })
      .then(function (src) { window.__ORION_COACH_SRC = src; });
  }
  function injectParent(BASE) {
    if (window.__orionWatch) return Promise.resolve();
    return fetch(BASE + "coach_parent.js", { cache: "no-store" })
      .then(function (r) { return r.text(); })
      .then(function (parent) { (0, eval)(parent); });
  }
  function schedule(BASE) {
  var go = function () {
      arm(BASE).catch(function () {});
    };
    if (inGame()) {
      go();
      return;
    }
    window.addEventListener("load", function () {
      go();
    });
    var fd = document.getElementById("frmDialog");
    if (fd) {
      fd.addEventListener("load", function () {
        injectParent(BASE).then(function () {
          if (window.__orionInject) {
            try { window.__orionInject(); } catch (e) {}
          }
        }).catch(function () {});
      });
    }
  }
  schedule(base());
})();
