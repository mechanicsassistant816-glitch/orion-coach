# Host Orion Coach (PC can be off)

The game still loads from Orion’s servers. What you host is **coach scripts**, **this landing page**, and **downloadables** (EXE/APK).

## 1. One-time setup (GitHub Pages)

1. Create a GitHub repo, e.g. `orion-coach` (public is fine for Pages).
2. Copy this project (or at least `coach_v8.js`, `coach_parent.js`, `COACH_GUIDE.html`, `build_site.py`, `.github/workflows/pages.yml`, `site/`).
3. Edit **`build_site.py`**:
   - `SITE_BASE` → `https://<your-user>.github.io/orion-coach`
   - `RELEASE` → `https://github.com/<your-user>/orion-coach/releases/latest`
4. Run: `python build_site.py`
5. Push to `main`. The workflow publishes **`site/dist`** to Pages.
6. In repo **Settings → Pages → Build and deployment → GitHub Actions**.

Live URL: `https://<your-user>.github.io/orion-coach/`

## 2. Upload binaries (desktop / phone)

GitHub Releases keep large files off git:

1. **Releases → New release** (tag e.g. `v1.0.0`).
2. Attach:
   - `desktop/orion-coach-desktop/release/OrionCoach-1.0.0-portable.exe`
   - `orion-coach-webview-signed.apk` (after you build it)
3. Keep asset names matching `index.html` links in `build_site.py`, or update links and rebuild the site.

## 3. How users get the coach

| Client | Works when your PC off |
|--------|-------------------------|
| **Portable EXE** | Yes — download from Releases |
| **Android APK** | Yes — download from Releases |
| **Browser bookmarklet** | Yes — `loader.js` + coach JS on Pages; user runs bookmark on hall tab |
| **Playing the fish game itself** | Always Orion’s CDN — not yours |

## 4. Bookmarklet

After Pages is live, open the site and drag **“Orion Coach”** to the bookmarks bar. Use it on the tab that shows the hall (parent of the Cocos iframe), not inside DevTools only.

## 5. HUD drag / collapse

- **Drag** the “ORION COACH” header.
- **− / +** collapses the panel; position is saved in `localStorage` (`orion_hud_ui_v1`).
- Console: `__orionBoot.setHud({ collapsed: true })` or `{ resetPos: true }`.

## 6. Other hosts

Same `site/dist` folder works on **Cloudflare Pages**, **Netlify**, or **S3 static website**. Point `SITE_BASE` at that origin and rebuild.

---

**Note:** Cross-origin rules prevent loading your coach from Pages *into* the game iframe automatically without the user running the bookmarklet (or using the desktop/APK build). That’s why the always-on link is **landing + loader + downloads**, not a full mirror of the hall.