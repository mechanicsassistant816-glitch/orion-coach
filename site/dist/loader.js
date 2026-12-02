/* Orion coach loader — host on Pages; use bookmarklet on the game hall tab */
(function () {
  var base = (document.currentScript && document.currentScript.src) || "";
  base = base.replace(/\/loader\.js(?:\?.*)?$/i, "/");
  if (!base) {
    console.error("orion loader: missing script src");
    return;
  }
  fetch(base + "coach_v8.js", { credentials: "omit" })
    .then(function (r) { return r.text(); })
    .then(function (txt) {
      window.__ORION_COACH_SRC = txt;
      var s = document.createElement("script");
      s.src = base + "coach_parent.js";
      s.async = false;
      document.head.appendChild(s);
    })
    .catch(function (e) { console.error("orion loader failed", e); });
})();
