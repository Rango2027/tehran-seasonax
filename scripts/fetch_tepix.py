"""Download the full daily history of the Tehran Stock Exchange Total Index ("شاخص کل")
with pytse-client (https://github.com/Glyphack/pytse-client) and write data/tepix.json.
scripts/update-data.mjs then merges that file into public/index.html together with the other assets.

Exit code 1 (and no file written) if TSETMC cannot be reached - the page keeps its previous TEPIX data."""
import json
import os
import sys

import jdatetime
from pytse_client import FinancialIndex

OUT = os.path.join(os.path.dirname(__file__), "..", "data", "tepix.json")

try:
    df = FinancialIndex(symbol="شاخص کل").history
except Exception as exc:  # network blocked, TSETMC down, library change ...
    print(f"TEPIX download failed: {exc!r}", file=sys.stderr)
    sys.exit(1)

if df is None or len(df) < 500:
    print(f"TEPIX download returned too few rows: {0 if df is None else len(df)}", file=sys.stderr)
    sys.exit(1)

rows = []
for _, r in df.sort_values("date").iterrows():
    d = r["date"].date() if hasattr(r["date"], "date") else r["date"]
    j = jdatetime.date.fromgregorian(date=d)
    close = float(r["close"])
    if close <= 0:
        continue
    rows.append({
        "date_jalali": f"{j.year:04d}/{j.month:02d}/{j.day:02d}",
        "t_tehran": d.isoformat(),
        "close": close,
    })

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", encoding="utf-8") as f:
    json.dump({"meta": {"currency": "POINTS", "source": "pytse-client / TSETMC"}, "data": rows}, f, ensure_ascii=False)
print(f"TEPIX: {len(rows)} rows, {rows[0]['date_jalali']} .. {rows[-1]['date_jalali']}")
