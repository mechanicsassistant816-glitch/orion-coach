"""Refresh embedded coach scripts before desktop build."""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent
ORION = ROOT.parent.parent
for name in ("coach_v8.js", "coach_parent.js"):
    shutil.copy2(ORION / name, ROOT / name)
guide = ORION / "COACH_GUIDE.html"
if guide.is_file():
    shutil.copy2(guide, ROOT / "COACH_GUIDE.html")
print("copied coach scripts into", ROOT)