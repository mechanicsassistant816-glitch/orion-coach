"""Build static site for GitHub Pages (player + coach assets)."""
import os
from pathlib import Path
import shutil
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "site"
DIST = ROOT / "site" / "dist"
EXT = SITE / "extension"
DIST.mkdir(parents=True, exist_ok=True)

_CRYPTO = DIST / "crypto-js.min.js"
if not _CRYPTO.is_file() or _CRYPTO.stat().st_size < 1000:
    try:
        urllib.request.urlretrieve(
            "https://cdnjs.cloudflare.com/ajax/libs/crypto-js/4.0.0/crypto-js.min.js",
            _CRYPTO,
        )
    except OSError:
        pass

SITE_BASE = "https://mechanicsassistant816-glitch.github.io/orion-coach"
HALL = "https://play.orionstars.vip/hot_play/orionstars777/"
RELEASE = "https://github.com/mechanicsassistant816-glitch/orion-coach/releases/latest"
APK_SRC = ROOT / "orion-coach-native-signed.apk"
APK_KIND = "Native build (no Frida gadget)"
if not APK_SRC.is_file():
    APK_SRC = ROOT / "orion-coach-webview-signed.apk"
    APK_KIND = "WebView + Frida gadget (fallback)"
ANDROID_PKG = "com.jfgame.OrionStars"
APK_DIST_NAME = "OrionCoach.apk"

from embed_coach_priors import write_coach_with_priors

# Hub (session ledger) metadata for pages served from site/dist. The proxied hall
# gets the same tags injected by hall_proxy.py; these cover the launcher, login and
# play pages when they are served straight from this server or from Pages.
HUB_URL = os.environ.get("ORION_COACH_HUB", "https://abliterated.tail426e74.ts.net/coach")
# This is the single source of the shared secret for every generated artifact:
# the meta tags below, the APK/EXE/extension builds. Rotate here (see
# COACH_SESSIONS.md) and rebuild through sync_coach_all.ps1.
PINNED_SESSION_TOKEN = "pE0w-TQ7GRucYCRDl7wnvStfr5EizI2s8W1P0UubfII"
# Pinned fallback: build_site.py also runs on a box (or an agent shell) where
# ORION_SESSION_TOKEN is not exported, and a missing token meta made page-served
# clients post unauthenticated to a fail-closed hub (401 on every checkpoint).
HUB_TOKEN = (os.environ.get("ORION_SESSION_TOKEN") or "").strip() or PINNED_SESSION_TOKEN
HUB_META = (
    f'  <meta name="orion-coach-hub" content="{HUB_URL}"/>\n'
    + (f'  <meta name="orion-coach-token" content="{HUB_TOKEN}"/>\n' if HUB_TOKEN else "")
)

if (ROOT / "coach_v8.js").is_file():
    write_coach_with_priors(DIST / "coach_v8.js")
for name in ("coach_parent.js", "COACH_GUIDE.html", "HIGHLIGHTS.html"):
    src = ROOT / name
    if src.is_file():
        shutil.copy2(src, DIST / name)
for data_name in ("record_priors.json", "record_stats.json", "fish_type_worth.json"):
    p = ROOT / "data" / data_name
    if p.is_file():
        shutil.copy2(p, DIST / data_name)

# Pack extension for one-time Chrome install (injects coach on hall, like Electron).
# The runtime-only deploy on abliterated may not carry site/extension, so this must
# not be a hard requirement: a missing folder should warn, not kill the server.
zip_path = DIST / "orion-coach-extension.zip"
if EXT.is_dir():
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in ("manifest.json", "inject.js"):
            p = EXT / f
            if p.is_file():
                zf.write(p, arcname=f)
else:
    print("warn: no site/extension - extension zip not rebuilt")

loader = """/* Orion coach loader (bookmarklet fallback) */
(function () {
  var base = (document.currentScript && document.currentScript.src) || "";
  base = base.replace(/\\/loader\\.js(?:\\?.*)?$/i, "/");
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
"""
(DIST / "loader.js").write_text(loader, encoding="utf-8")

coach_boot = """/* Proxied hall: coach only in game iframe — never hook hall login WebSocket. */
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
"""
(DIST / "coach_boot.js").write_text(coach_boot, encoding="utf-8")

play_page = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
""" + HUB_META + """  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
  <title>Orion Coach — Loading</title>
  <style>
    html, body { margin: 0; min-height: 100vh; background: #0c141c; color: #9fb8cc;
      font: 16px system-ui, sans-serif; display: flex; align-items: center; justify-content: center; }
  </style>
</head>
<body>
  <p>Loading hall…</p>
  <script>
    (function () {
      var q = location.search || "";
      if (!q || q.length < 3) {
        location.replace("login.html");
        return;
      }
      var parts = location.pathname.split("/play")[0];
      var hall = parts + (parts.endsWith("/") || parts === "" ? "" : "/") + "h/hot_play/orionstars777/index.html";
      if (!hall.startsWith("/")) hall = "/" + hall;
      location.replace(hall + q + location.hash);
    })();
  </script>
</body>
</html>
"""
(DIST / "play.html").write_text(play_page, encoding="utf-8")

hall_login_js = r"""/* inlined on login page — no second .js fetch (Tailscale strips /coach on backend). */
(function () {
  var DEFAULT_GID = "2070";
  function apiUrl() {
    return location.origin + "/coach/api/login";
  }
  function showErr(msg) {
    var err = document.getElementById("err");
    err.textContent = msg;
    err.style.display = "block";
    var st = document.getElementById("status");
    if (st) { st.textContent = ""; st.style.display = "none"; }
  }
  function showStatus(msg) {
    var st = document.getElementById("status");
    if (!st) return;
    st.textContent = msg;
    st.style.display = "block";
    var err = document.getElementById("err");
    if (err) err.style.display = "none";
  }
  function startLogin() {
    var btn = document.getElementById("go");
    var account = document.getElementById("account").value.trim();
    var password = document.getElementById("password").value;
    if (!account || !password) {
      showErr("Account and password are required.");
      return;
    }
    btn.disabled = true;
    btn.textContent = "Signing in\u2026";
    showStatus("Contacting coach server\u2026");
    fetch(apiUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: account, password: password, gid: DEFAULT_GID }),
    })
      .then(function (r) {
        return r.text().then(function (txt) {
          var j = null;
          try { j = JSON.parse(txt); } catch (e) {}
          return { status: r.status, j: j, txt: txt };
        });
      })
      .then(function (res) {
        btn.disabled = false;
        btn.textContent = "Play with coach";
        if (res.j && res.j.ok && res.j.redirect) {
          showStatus("Opening hall\u2026");
          location.href = res.j.redirect.charAt(0) === "/"
            ? (location.origin + res.j.redirect)
            : res.j.redirect;
          return;
        }
        if (res.j && res.j.error) {
          showErr(res.j.error);
          return;
        }
        showErr("Login failed (" + res.status + ").");
      })
      .catch(function (e) {
        btn.disabled = false;
        btn.textContent = "Play with coach";
        showErr("Cannot reach " + apiUrl() + ". Restart coach on the PC, then hard-refresh this page.");
      });
  }
  function wire() {
    var form = document.getElementById("f");
    var btn = document.getElementById("go");
    if (!form || !btn) {
      showErr("Login page failed to load. Hard-refresh or use /coach/login.html");
      return;
    }
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      startLogin();
    });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      startLogin();
    });
  }
  wire();
})();
"""

hall_login_page = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
""" + HUB_META + """  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
  <meta name="apple-mobile-web-app-capable" content="yes"/>
  <meta name="theme-color" content="#0c141c"/>
  <title>Orion Coach — Sign in</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; min-height: 100dvh;
      font: 16px/1.45 system-ui, -apple-system, sans-serif;
      color: #eaf6ff; background: radial-gradient(120% 80% at 50% 0%, #1a3348 0%, #0c141c 55%);
      padding: max(20px, env(safe-area-inset-top)) 20px 24px;
    }
    h1 { margin: 0; font-size: 1.35rem; letter-spacing: 0.12em; color: #7fd9ff; text-align: center; }
    .sub { text-align: center; color: #9fb8cc; font-size: 0.9rem; margin: 8px 0 24px; }
    form { max-width: 420px; margin: 0 auto; padding: 18px; border-radius: 14px;
      border: 1px solid #2d4d6a; background: rgba(8, 18, 28, 0.85); }
    label { display: block; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.1em;
      color: #6ab0d8; margin: 12px 0 6px; }
  input { width: 100%; padding: 12px; border-radius: 8px; border: 1px solid #3d6a94;
      background: #0a1622; color: #fff; font-size: 16px; }
    button { width: 100%; margin-top: 18px; padding: 14px; border: 0; border-radius: 10px;
      font-size: 1rem; font-weight: 600; color: #fff;
      background: linear-gradient(180deg, #2d7a48, #1f5532); }
    .hint { font-size: 0.8rem; color: #8aa6be; margin-top: 14px; line-height: 1.4; }
    .err { color: #ff8a8a; margin-top: 10px; font-size: 0.9rem; display: none; }
    #status { color: #9fd4ff; margin-top: 8px; font-size: 0.9rem; display: none; text-align: center; }
    .foot { text-align: center; margin-top: 20px; font-size: 0.8rem; }
    .foot a { color: #8fd4ff; }
  </style>
</head>
<body>
  <h1>ORION COACH</h1>
  <p class="sub">Sign in — same account as the Orion Stars app</p>
  <form id="f" autocomplete="on" onsubmit="return false">
    <label for="account">Account</label>
    <input id="account" name="account" type="text" autocomplete="username" required/>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required/>
    <p id="status"></p>
    <p id="err" class="err" role="alert"></p>
    <button type="button" id="go">Play with coach</button>
    <p class="hint">Uses the same account as the Orion Stars app — no game ID needed; coach opens the
      orionstars777 fish hall (Mummy 2070) like the desktop EXE.</p>
  </form>
  <script>
""" + hall_login_js + """
  </script>
  <p class="foot"><a href="./">Back</a></p>
</body>
</html>
"""
(DIST / "login.html").write_text(hall_login_page, encoding="utf-8")
(DIST / "hall_login.js").write_text(hall_login_js, encoding="utf-8")

hall_xhr_fix = """/* Proxied /coach/h: hall config XHR uses wrong .../orionstars777/plat/ prefix. */
(function () {
  var open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var rest = Array.prototype.slice.call(arguments, 2);
    if (typeof url === "string") {
      url = url.replace(/(\\/hot_play\\/)[^/]+(\\/plat\\/)/, "$1$2");
    }
    return open.apply(this, [method, url].concat(rest));
  };
})();
"""

hall_ws_fix = """/* HTTPS hall: login socket must be wss://game.orionstars.vip:7878/ with subprotocol. */
(function () {
  var O = window.WebSocket;
  if (!O || window.__orionWsFix) return;
  window.__orionWsFix = true;
  function fixUrl(url) {
    if (typeof url !== "string") return url;
    if (/^ws:\\/\\/34\\.213\\.5\\.211/i.test(url)) return "wss://game.orionstars.vip:7878/";
    if (/^wss?:\\/\\/game\\.orionstars\\.vip:8600/i.test(url)) return "wss://game.orionstars.vip:7878/";
    if (/^ws:\\/\\/game\\.orionstars\\.vip/i.test(url)) {
      return url.replace(/^ws:\\/\\/game\\.orionstars\\.vip:\\d*/i, "wss://game.orionstars.vip:7878");
    }
    if (/^ws:\\/\\//i.test(url) && location.protocol === "https:") {
      return url.replace(/^ws:\\/\\//i, "wss://");
    }
    return url;
  }
  function W(url, protocols) {
    url = fixUrl(url);
    return protocols !== undefined ? new O(url, protocols) : new O(url);
  }
  W.prototype = O.prototype;
  W.CONNECTING = O.CONNECTING;
  W.OPEN = O.OPEN;
  W.CLOSING = O.CLOSING;
  W.CLOSED = O.CLOSED;
  window.WebSocket = W;
})();
"""
(DIST / "hall_xhr_fix.js").write_text(hall_xhr_fix, encoding="utf-8")
(DIST / "hall_ws_fix.js").write_text(hall_ws_fix, encoding="utf-8")

hall_ui_fix = """/* Hall shell: forced splash + bottom status (tipText lives in hidden #enterGame). */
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
    line("Loading hall\\u2026 (login + config)");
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
"""
(DIST / "hall_ui_fix.js").write_text(hall_ui_fix, encoding="utf-8")

if APK_SRC.is_file():
    shutil.copy2(APK_SRC, DIST / APK_DIST_NAME)
    print("copied", APK_SRC.name, "->", DIST / APK_DIST_NAME, f"({APK_KIND})")
else:
    print("warn: no APK found —", APK_SRC.name, "or webview fallback")

APK_SIZE_MB = f"{APK_SRC.stat().st_size / (1024 * 1024):.0f}" if APK_SRC.is_file() else "?"

# The launcher links the portable EXE relatively (index.html / launcher.html), but
# nothing ever put the file in dist, so that button was a 404 on Pages. electron-builder
# drops it under release/, so copy it across when it is there. It is .gitignore'd on
# main (releases are the long-term home), but _push_ghpages.py publishes dist from a
# repo with no .gitignore, so the copy is what actually ships.
EXE_DIST_NAME = "OrionCoach-1.0.0-portable.exe"
EXE_SRC = ROOT / "desktop" / "orion-coach-desktop" / "release" / EXE_DIST_NAME
EXE_SIZE_MB = "?"
if EXE_SRC.is_file():
    shutil.copy2(EXE_SRC, DIST / EXE_DIST_NAME)
    EXE_SIZE_MB = f"{EXE_SRC.stat().st_size / (1024 * 1024):.0f}"
    print("copied", EXE_SRC.name, "->", DIST / EXE_DIST_NAME)
else:
    print("warn: no portable EXE at", EXE_SRC, "- launcher EXE link will 404")

launcher = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
{HUB_META}  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
  <meta name="theme-color" content="#0c141c"/>
  <meta name="apple-mobile-web-app-capable" content="yes"/>
  <title>Orion Coach — Play</title>
  <style>
    * {{ box-sizing: border-box; }}
  body {{
    margin: 0; min-height: 100vh; min-height: 100dvh;
    font: 16px/1.45 system-ui, -apple-system, sans-serif;
    color: #eaf6ff; background: radial-gradient(120% 80% at 50% 0%, #1a3348 0%, #0c141c 55%);
    padding: max(20px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom));
  }}
  h1 {{ margin: 0; font-size: 1.35rem; letter-spacing: 0.12em; color: #7fd9ff; text-align: center; }}
  .sub {{ text-align: center; color: #9fb8cc; font-size: 0.9rem; margin: 8px 0 28px; }}
  .card {{
    max-width: 420px; margin: 0 auto 14px; padding: 16px 18px; border-radius: 14px;
    border: 1px solid #2d4d6a; background: rgba(8, 18, 28, 0.85);
  }}
  .card h2 {{ margin: 0 0 6px; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.14em; color: #6ab0d8; }}
  .btn {{
    display: block; width: 100%; text-align: center; padding: 14px 16px; margin-top: 10px;
    border-radius: 10px; border: 1px solid #3d6a94; background: #1e3a52; color: #fff;
    text-decoration: none; font-size: 1rem; font-weight: 600;
  }}
  .btn.primary {{ background: linear-gradient(180deg, #2d7a48, #1f5532); border-color: #4a9a62; }}
  .btn.secondary {{ background: #243650; }}
  .hint {{ font-size: 0.8rem; color: #8aa6be; margin: 8px 0 0; line-height: 1.4; }}
  .foot {{ max-width: 420px; margin: 22px auto 0; text-align: center; font-size: 0.8rem; }}
  .foot a {{ color: #8fd4ff; }}
  </style>
</head>
<body>
  <h1>ORION COACH</h1>
  <p class="sub">Coach HUD in your browser (phone or PC)</p>

  <div class="card" id="play-card">
    <h2>Play</h2>
    <a class="btn primary" href="login.html">Sign in &amp; play (coach in browser)</a>
    <p class="hint">Orion&apos;s browser hall needs your account ticket — sign in here, then the coach loads in the game.</p>
  </div>

  <div class="card" id="android-card">
    <h2>Android</h2>
    <a class="btn primary" href="{APK_DIST_NAME}">Download coach APK (~{APK_SIZE_MB} MB)</a>
    <p class="hint">{APK_KIND}. Same HUD as browser coach. Uninstall stock Orion Stars first if install says signatures conflict (<code>{ANDROID_PKG}</code>).</p>
  </div>

  <div class="card" id="pc-card">
    <h2>PC shortcuts</h2>
    <a class="btn secondary" href="{EXE_DIST_NAME}">Windows portable EXE (~{EXE_SIZE_MB} MB)</a>
    <p class="hint">Same coach as the browser play page, without using a browser.</p>
    <a class="btn secondary" href="web.html">Desktop Chrome (extension helper)</a>
    <p class="hint">Only if you play on the raw orionstars site instead of Play now.</p>
  </div>

  <p class="foot">
    <a href="HIGHLIGHTS.html">Highlights</a> ·
    <a href="COACH_GUIDE.html">HUD guide</a> ·
    <a href="install.html">Browser helper</a>
  </p>
</body>
</html>
"""
(DIST / "launcher.html").write_text(launcher, encoding="utf-8")

# EXE-like web entry: full-window hall + coach via extension (parent cannot inject cross-origin).
index = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"/>
  <title>Orion Stars Coach</title>
  <style>
    html, body {{ margin: 0; height: 100%; overflow: hidden; background: #000; }}
    #hall {{
      position: fixed; border: 0; inset: 0; width: 100%; height: 100%;
    }}
    #overlay {{
      position: fixed; inset: 0; z-index: 20; display: flex; align-items: center; justify-content: center;
      background: rgba(8, 14, 22, 0.94); color: #eaf6ff; font: 14px/1.5 system-ui, sans-serif;
      text-align: center; padding: 24px;
    }}
    #overlay.hidden {{ display: none; }}
    #overlay h1 {{ margin: 0 0 8px; font-size: 17px; letter-spacing: 0.06em; color: #7fd9ff; }}
    #overlay p {{ margin: 0.5em 0; max-width: 420px; color: #b8d0e8; font-size: 13px; }}
    #overlay a {{ color: #8fd4ff; }}
    .row {{ margin-top: 14px; display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; }}
    .btn {{
      display: inline-block; padding: 8px 14px; border-radius: 8px; border: 1px solid #3d6a94;
      background: #1e3a52; color: #fff; text-decoration: none; font-size: 13px;
    }}
    .btn.primary {{ background: #245a38; border-color: #4a9a62; }}
  </style>
</head>
<body>
  <iframe id="hall" title="Orion Stars" src="{HALL}" allow="fullscreen; clipboard-read; clipboard-write"></iframe>
  <div id="overlay">
    <div>
      <h1>ORION COACH</h1>
      <p id="status">Opening hall…</p>
      <p id="help">First visit: install the browser helper once (same auto-inject as the Windows app), then reload this page.</p>
      <div class="row">
        <a class="btn primary" href="orion-coach-extension.zip">Install browser helper</a>
        <a class="btn" href="{EXE_DIST_NAME}">Windows app (EXE)</a>
        <a class="btn" href="{APK_DIST_NAME}">Android app (APK)</a>
        <a class="btn" href="./">Launcher</a>
        <a class="btn" href="HIGHLIGHTS.html">Highlights</a>
        <a class="btn" href="COACH_GUIDE.html">HUD guide</a>
      </div>
    </div>
  </div>
  <script>
    (function () {{
      var o = document.getElementById("overlay");
      var st = document.getElementById("status");
      window.addEventListener("message", function (ev) {{
        if (ev.data && ev.data.type === "orion-coach-ready") {{
          o.classList.add("hidden");
        }}
      }});
      setTimeout(function () {{
        st.textContent = "If the HUD does not show, install the browser helper and reload.";
      }}, 4000);
      setTimeout(function () {{ o.classList.add("hidden"); }}, 12000);
    }})();
  </script>
</body>
</html>
"""
(DIST / "web.html").write_text(index, encoding="utf-8")
(DIST / "index.html").write_text(launcher, encoding="utf-8")

shutil.copytree(EXT, DIST / "extension", dirs_exist_ok=True) if EXT.is_dir() else None

help_html = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><title>Install browser helper</title>
<style>body{{font:15px system-ui;max-width:640px;margin:2rem auto;padding:0 1rem;color:#222}}</style>
</head><body>
<h1>One-time setup (Chrome / Edge)</h1>
<ol>
  <li>Download <a href="orion-coach-extension.zip">orion-coach-extension.zip</a> and unzip.</li>
  <li>Open <code>chrome://extensions</code> → Developer mode → <strong>Load unpacked</strong> → select the folder.</li>
  <li>Open <a href="web.html">Play in browser</a> again — hall full screen with coach (like the EXE).</li>
</ol>
<p>Android: <a href="{APK_DIST_NAME}">Download {APK_DIST_NAME}</a> from this site ({APK_KIND}).</p>
<p>Windows without browser setup: use the <a href="{RELEASE}/download/OrionCoach-1.0.0-portable.exe">portable EXE</a> from Releases.</p>
</body></html>"""
(DIST / "install.html").write_text(help_html, encoding="utf-8")

print("wrote", DIST)