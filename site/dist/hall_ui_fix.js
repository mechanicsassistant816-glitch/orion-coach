/* Hall shell: forced splash + bottom status (tipText lives in hidden #enterGame). */
(function () {
  var q = location.search || "";
  if (!q || q.length < 8) {
    location.replace(location.origin + "/coach/login.html");
    return;
  }
  function line(msg, err) {
    var sp = document.getElementById("splash");
    if (sp) {
      sp.style.setProperty("display", "block", "important");
      sp.style.setProperty("visibility", "visible", "important");
    }
    var el = document.getElementById("orion-helptext");
    if (el) el.textContent = String(msg).slice(0, 240);
    if (err && el) el.style.color = "#ffb4b4";
  }
  document.addEventListener("DOMContentLoaded", function () {
    line("Loading hall\u2026 (login + config)");
  });
  window.addEventListener("error", function (e) {
    if (e && e.filename && e.filename.indexOf("vconsole") >= 0) return;
    line("Script error: " + (e && e.message ? e.message : "unknown"), true);
  });
  window.setInterval(function () {
    try {
      var eg = document.getElementById("enterGame");
      if (eg && eg.style.display === "block") return;
      var sp = document.getElementById("splash");
      if (sp) sp.style.setProperty("display", "block", "important");
    } catch (e) {}
  }, 800);
})();
