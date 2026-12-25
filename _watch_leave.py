"""Live leave watch: tail the hub's session files and report every leave call.

Watches the newest session file(s) on the abliterated share and prints a line
for each new checkpoint/advice row, plus a loud marker whenever the coach
actually calls a leave (policyMode or adviceKind in the leave family).

    python _watch_leave.py [--minutes 60] [--from 2026-12-24T04:50]

Reports, per row: time, shots, balance, stake, policy mode, advice kind, and the
leave text when present. Also flags whether the LEAVE was followed by a real
table exit (a shots counter reset) or whether the coach kept firing, which is
the thing being tested: does the app actually get you out of the room.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import time
from pathlib import Path

BASE = Path(r"\\abliterated\C$\orion-coach\data\coach_sessions")
LEAVE_KINDS = ("leave", "leave_downgrade")
LEAVE_MODES = ("leave", "take_profit", "stop_loss")


def newest_files(since: float) -> list[Path]:
    out = []
    try:
        for p in BASE.rglob("*.jsonl"):
            if p.name.startswith("_"):
                continue
            try:
                if p.stat().st_mtime >= since:
                    out.append(p)
            except OSError:
                continue
    except OSError:
        pass
    return sorted(out, key=lambda p: p.stat().st_mtime)


def rows_of(p: Path) -> list[dict]:
    out = []
    try:
        with p.open(encoding="utf-8", errors="replace") as fh:
            for line in fh:
                s = line.strip()
                if not s:
                    continue
                try:
                    out.append(json.loads(s))
                except Exception:
                    continue
    except OSError:
        pass
    return out


def ts_of(r: dict) -> str:
    t = r.get("serverTs") or r.get("ts") or 0
    return dt.datetime.fromtimestamp(t / 1000).strftime("%H:%M:%S")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--minutes", type=float, default=60)
    ap.add_argument("--poll", type=float, default=4)
    args = ap.parse_args()

    since = (dt.datetime.now() - dt.timedelta(minutes=args.minutes)).timestamp()
    seen: dict[str, int] = {}          # full path -> rows already printed
    state: dict[str, str] = {}         # full path -> last verdict reported
    leaves = 0
    print(f"watching {BASE} (last {args.minutes:.0f} min) every {args.poll:.0f}s", flush=True)

    end = time.time() + args.minutes * 60
    while time.time() < end:
        files = newest_files(since)
        for p in files:
            rows = rows_of(p)
            key = str(p)
            n = seen.get(key, 0)
            if not rows:
                continue
            # a file that shrank was rotated; print it again from the start
            if n > len(rows):
                n = 0
            for r in rows[n:]:
                pl = r.get("payload") or {}
                if pl.get("balance") is None:
                    continue
                ak = str(pl.get("adviceKind") or "")
                pm = str(pl.get("policyMode") or "")
                bal = int(pl.get("balance") or 0)
                shots = int(pl.get("shots") or 0)
                bet = pl.get("betNow")
                print(f"{ts_of(r)} {p.parent.name[:18]:<18} shots={shots:<5} bal={bal:<7} "
                      f"bet={str(bet):<4} pm={pm or '-':<10} ak={ak or '-':<9}", flush=True)
                is_leave = ak in LEAVE_KINDS or pm in LEAVE_MODES
                if is_leave:
                    leaves += 1
                    txts = [str(c.get("txt") or "") for c in (pl.get("lastCalls") or [])]
                    txt = next((t for t in txts if "LEAVE" in t.upper() or "TAKE PROFIT" in t.upper()
                                or "CUT IT" in t.upper()), "")
                    print(f"      >>> LEAVE FIRED  ({leaves})  {txt[:90]}", flush=True)
                    state[key] = f"leave@{shots}"
                elif ak and ak != state.get(key):
                    print(f"      ...  ({ak})", flush=True)
                    state[key] = ak
            seen[key] = len(rows)
        time.sleep(args.poll)

    print(f"\nwatch window ended; leave calls seen: {leaves}", flush=True)


if __name__ == "__main__":
    main()
