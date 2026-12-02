# One-shot: build site + push to GitHub Pages (Actions workflow)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
python build_site.py
if (-not (Test-Path .git)) { git init -b main }
git add .gitignore build_site.py HOSTING.md COACH_GUIDE.html coach_v8.js coach_parent.js
git add .github/workflows/pages.yml site/
git add desktop/orion-coach-desktop/main.js desktop/orion-coach-desktop/package.json
git add desktop/orion-coach-desktop/prepare_desktop.py desktop/orion-coach-desktop/coach_v8.js
git add desktop/orion-coach-desktop/coach_parent.js desktop/orion-coach-desktop/COACH_GUIDE.html
$st = git status --porcelain
if ($st) {
  git commit -m "Publish Orion Coach site and desktop bundle sources"
}
if (-not (git remote get-url origin 2>$null)) {
  gh repo create orion-coach --public --source=. --remote=origin --push --description "Orion Stars fish-table coach (HUD, hosting, desktop)"
} else {
  git push -u origin main
}
Write-Host "Site URL: https://mechanicsassistant816-glitch.github.io/orion-coach/"