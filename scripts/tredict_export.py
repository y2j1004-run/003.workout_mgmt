#!/usr/bin/env python3
"""Builds the app's Tredict import file from Tredict connector output.

Claude runs this in a session that has the Tredict connector:
  1. activity-list (extendedSummary=1, pageSize=1000) -> save the tool output to a text file
  2. sleep-list -> save the tool output to a text file (optional)
  3. python3 scripts/tredict_export.py ACTIVITIES.txt [SLEEP.txt] -o tredict-YYYYMMDD.json

The output holds personal health data: write it outside the repository (it is never committed).
The app (설정 → Tredict 가져오기) does the conversion; this only cuts the CSV parts out.
"""

import argparse
import datetime
import json
import re
import sys


def after_separator(text: str) -> str:
    """The data part of a Tredict tool output comes after a line holding only ----."""
    m = re.search(r"^\s*----\s*$", text, re.M)
    return text[m.end():] if m else text


def activities_csv(text: str) -> str:
    lines = [l.strip() for l in after_separator(text).strip().splitlines()]
    return "\n".join(l for l in lines if l) + "\n"


def sleep_map(text: str) -> dict:
    lines = [l.strip() for l in after_separator(text).strip().splitlines() if l.strip()]
    if len(lines) < 2:
        return {}
    dates = lines[0].split(",")
    values = re.findall(r"\[(\d+)\s*,\s*\d+\]", lines[1])
    return {d: int(v) for d, v in zip(dates, values)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("activities")
    ap.add_argument("sleep", nargs="?")
    ap.add_argument("-o", "--out", required=True)
    a = ap.parse_args()
    with open(a.activities, encoding="utf-8") as f:
        acts = activities_csv(f.read())
    sleep = {}
    if a.sleep:
        with open(a.sleep, encoding="utf-8") as f:
            sleep = sleep_map(f.read())
    out = {
        "format": "tredict-export/1",
        "exportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "activities": acts,
        "sleep": sleep,
    }
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"activities: {acts.count(chr(10)) - 1} rows, sleep: {len(sleep)} nights -> {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
