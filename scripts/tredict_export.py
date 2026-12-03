#!/usr/bin/env python3
"""Builds the app's Tredict import file from Tredict connector output.

Claude runs this in a session that has the Tredict connector:
  1. call activity-list (extendedSummary=1) and sleep-list
  2. python3 tredict_export.py --from-transcript -o tredict-YYYYMMDD.json
     (reads the newest results of those two calls from this session's own transcript under
     ~/.claude/projects, so nothing is copied by hand), or pass saved tool outputs:
     python3 tredict_export.py ACTIVITIES.txt [SLEEP.txt] -o OUT.json

The output holds personal health data: write it outside the repository (it is never committed).
The app (설정 → Tredict 가져오기) does the conversion; this only cuts the CSV parts out.
"""

import argparse
import datetime
import glob
import json
import os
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


ACT_MARK = "'activityList' for the list of activities"
SLEEP_MARK = "list of sleep entries tuples"
SAVED = re.compile(r"(/\S+?mcp-Tredict-(activity-list|sleep-list)-[\w-]+\.txt)")


def strings(x):
    if isinstance(x, str):
        yield x
    elif isinstance(x, dict):
        for v in x.values():
            yield from strings(v)
    elif isinstance(x, list):
        for v in x:
            yield from strings(v)


def from_transcript() -> tuple:
    """Newest activity-list and sleep-list results in the newest session transcript."""
    files = sorted(glob.glob(os.path.expanduser("~/.claude/projects/*/*.jsonl")), key=os.path.getmtime)
    if not files:
        sys.exit("no session transcript found")
    acts = sleep = None
    with open(files[-1], encoding="utf-8") as f:
        for line in f:
            if "Tredict" not in line and ACT_MARK not in line and SLEEP_MARK not in line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            for s in strings(obj):
                m = SAVED.search(s)
                if m and "exceeds maximum" in s and os.path.exists(m.group(1)):
                    # too long to show: the result was saved to a file
                    with open(m.group(1), encoding="utf-8") as g:
                        s = g.read()
                # only the tool results themselves, which start with Tredict's own instructions
                head = s.lstrip()[:300]
                if head.startswith("You'll receive") and ACT_MARK in head and "----" in s:
                    acts = s
                elif head.startswith("Find the list") and SLEEP_MARK in head and "----" in s:
                    sleep = s
    if acts is None:
        sys.exit("no Tredict activity-list result in " + files[-1])
    return acts, sleep or ""


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("activities", nargs="?")
    ap.add_argument("sleep", nargs="?")
    ap.add_argument("--from-transcript", action="store_true")
    ap.add_argument("-o", "--out", required=True)
    a = ap.parse_args()
    if a.from_transcript:
        act_text, sleep_text = from_transcript()
    else:
        if not a.activities:
            ap.error("give ACTIVITIES or --from-transcript")
        with open(a.activities, encoding="utf-8") as f:
            act_text = f.read()
        sleep_text = ""
        if a.sleep:
            with open(a.sleep, encoding="utf-8") as f:
                sleep_text = f.read()
    acts = activities_csv(act_text)
    sleep = sleep_map(sleep_text) if sleep_text else {}
    if acts.count("\n") < 2 and not sleep:
        sys.exit("nothing to export")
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
