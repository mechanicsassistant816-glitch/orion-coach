/* Orion coach loader (bookmarklet fallback) */
(function () {
  var base = (document.currentScript && document.currentScript.src) || "";
  base = base.replace(/\/loader\.js(?:\?.*)?$/i, "/");
  if (!base) return;
  fetch(base + "coach_v8.js", { credentials: "omit" })
    .then(function (r) { return r.text(); })
    .then(function (txt) {
      window.__ORION_COACH_SRC = txt;
      var s = document.createElement("script");
      s.src = base + "coach_parent.js";
      document.head.appendChild(s);
    });
})();
