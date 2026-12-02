"""Build static site for GitHub Pages / any static host (always-on coach assets)."""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "site" / "dist"
DIST.mkdir(parents=True, exist_ok=True)

# --- assets copied each build ---
for name in ("coach_v8.js", "coach_parent.js", "COACH_GUIDE.html"):
    src = ROOT / name
    if src.is_file():
        shutil.copy2(src, DIST / name)

loader = """/* Orion coach loader — host on Pages; use bookmarklet on the game hall tab */
(function () {
  var base = (document.currentScript && document.currentScript.src) || "";
  base = base.replace(/\\/loader\\.js(?:\\?.*)?$/i, "/");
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
"""
(DIST / "loader.js").write_text(loader, encoding="utf-8")

# Edit SITE_BASE when you know your Pages URL (no trailing slash).
SITE_BASE = "https://mechanicsassistant816-glitch.github.io/orion-coach"
HALL = "https://play.orionstars.vip/hot_play/orionstars777/"
RELEASE = "https://github.com/mechanicsassistant816-glitch/orion-coach/releases/latest"

bookmarklet = (
    "javascript:(function(){var s=document.createElement('script');"
    f"s.src='{SITE_BASE}/loader.js';document.head.appendChild(s);"
    "})();"
)

index = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Orion Coach — play &amp; downloads</title>
  <style>
    body {{ font: 16px/1.5 system-ui, sans-serif; margin: 0; background: #0c141c; color: #dce8f4; }}
    .wrap {{ max-width: 720px; margin: 0 auto; padding: 2rem 1.25rem 3rem; }}
    h1 {{ font-size: 1.6rem; }}
    a {{ color: #5eb8ff; }}
    .card {{ background: #121c28; border: 1px solid #2a3d52; border-radius: 10px; padding: 1rem 1.15rem; margin: 1rem 0; }}
    code, pre {{ background: #1a2736; padding: 0.15em 0.4em; border-radius: 4px; font-size: 0.9em; }}
    pre {{ padding: 0.75rem; overflow-x: auto; }}
    .btn {{ display: inline-block; margin: 0.35rem 0.5rem 0.35rem 0; padding: 0.5rem 1rem;
      background: #1e3a52; border: 1px solid #3d6a94; border-radius: 8px; color: #eaf6ff; text-decoration: none; }}
    .btn.primary {{ background: #245a38; border-color: #4a9a62; }}
    ol {{ color: #9fb8cc; }}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Orion Coach</h1>
    <p>Fish-table coach (HUD, rings, bet assist). This page stays online on GitHub Pages while your PC is off.</p>

    <div class="card">
      <h2 style="margin-top:0">Desktop (coach built in)</h2>
      <p>Portable Windows app — no paste, no bookmarklet.</p>
      <a class="btn primary" href="{RELEASE}/download/OrionCoach-1.0.0-portable.exe">Download OrionCoach portable</a>
      <a class="btn" href="{RELEASE}">All releases</a>
    </div>

    <div class="card">
      <h2 style="margin-top:0">Android (coach in WebView)</h2>
      <p>Install signed APK from Releases (upload <code>orion-coach-webview-signed.apk</code> once).</p>
      <a class="btn primary" href="{RELEASE}/download/orion-coach-webview-signed.apk">Download Android APK</a>
    </div>

    <div class="card">
      <h2 style="margin-top:0">Chrome / hall in browser</h2>
      <ol>
        <li>Open the <a href="{HALL}" target="_blank" rel="noopener">Orion Stars hall</a> and sign in to a table.</li>
        <li>Drag this link to your bookmarks bar: <a href="{bookmarklet}">Orion Coach</a></li>
        <li>On the hall tab, click the bookmark once (re-click after changing tables if needed).</li>
      </ol>
      <p>Loader URL: <code>{SITE_BASE}/loader.js</code></p>
    </div>

    <div class="card">
      <h2 style="margin-top:0">HUD guide</h2>
      <a class="btn" href="COACH_GUIDE.html">Open COACH_GUIDE.html</a>
    </div>

    <p style="font-size:0.85rem;color:#8fa8be">Update <code>build_site.py</code> SITE_BASE and your GitHub username, run <code>python build_site.py</code>, push <code>site/dist</code> via Pages workflow.</p>
  </div>
</body>
</html>
"""
(DIST / "index.html").write_text(index, encoding="utf-8")

print("wrote", DIST)
print("Set SITE_BASE in build_site.py to your real Pages URL before publishing.")