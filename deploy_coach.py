"""Build a one-shot Chrome console paste bundle for the parent window."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent
coach = (ROOT / "coach_v8.js").read_text(encoding="utf-8")
parent = (ROOT / "coach_parent.js").read_text(encoding="utf-8")

# Escape for embedding in a double-quoted JS string (minimal).
def js_str(s: str) -> str:
    return (
        s.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\r", "")
        .replace("\n", "\\n")
    )

bundle = (
    "// === ORION coach deploy (parent console) ===\n"
    '(function(){\n'
    'window.__ORION_COACH_SRC="' + js_str(coach) + '";\n'
    + parent
    + "\n})();"
)

out = ROOT / "coach_deploy_paste.js"
out.write_text(bundle, encoding="utf-8")
print("wrote", out, "bytes", out.stat().st_size)
print("Open game hall in Chrome -> F12 Console -> paste file contents -> Enter")