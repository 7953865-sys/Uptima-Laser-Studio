#!/usr/bin/env python3
"""Daily download report for PiLight's public releases (stevemakeseverything/PiLight-site).

GitHub counts every download of a release file. This reads those counts with `gh`, keeps one snapshot a day in
a CSV, and writes a Markdown report: today's totals by system and release, and what changed since the last
snapshot. Nothing about the people downloading is known or kept: GitHub gives only a count per file.

    python3 scripts/download-report.py            # history and report in ~/Developer/PiLight-stats/
    python3 scripts/download-report.py --dir DIR

The history and the report stay out of the repo.
"""
import argparse
import csv
import datetime as dt
import subprocess
from collections import defaultdict
from pathlib import Path

REPO = "stevemakeseverything/PiLight-site"


def system_of(name: str) -> str:
    n = name.lower()
    if n.endswith(".dmg"):
        return "Mac"
    if n.endswith(".exe") or n.endswith(".msi"):
        return "Windows"
    if n.endswith(".deb"):
        return "Linux (.deb)"
    if n.endswith(".appimage"):
        return "Linux (AppImage)"
    return "Other"


def fetch():
    """(release, file, downloads) for every file of every release."""
    jq = '.[] | .tag_name as $t | .assets[] | [$t, .name, .download_count] | @tsv'
    out = subprocess.run(["gh", "api", "--paginate", f"repos/{REPO}/releases", "--jq", jq], check=True, capture_output=True, text=True).stdout
    return [(t, n, int(c)) for t, n, c in (line.split("\t") for line in out.splitlines() if line)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(Path.home() / "Developer" / "PiLight-stats"))
    args = ap.parse_args()
    d = Path(args.dir)
    d.mkdir(parents=True, exist_ok=True)
    hist = d / "downloads.csv"
    today = dt.date.today().isoformat()
    now = fetch()

    # history: date, release, file, total downloads so far (today's row replaced if run twice)
    old = []
    if hist.exists():
        with hist.open() as f:
            old = [r for r in csv.DictReader(f) if r["date"] != today]
    prev_date = max((r["date"] for r in old), default=None)
    prev = {(r["release"], r["file"]): int(r["downloads"]) for r in old if r["date"] == prev_date}
    with hist.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["date", "release", "file", "downloads"])
        for r in old:
            w.writerow([r["date"], r["release"], r["file"], r["downloads"]])
        for tag, name, n in now:
            w.writerow([today, tag, name, n])

    total = sum(n for _, _, n in now)
    new = sum(n - prev.get((t, f), 0) for t, f, n in now) if prev_date else None
    by_sys, by_sys_new = defaultdict(int), defaultdict(int)
    by_rel, by_rel_new = defaultdict(int), defaultdict(int)
    for t, f, n in now:
        by_sys[system_of(f)] += n
        by_rel[t] += n
        if prev_date:
            by_sys_new[system_of(f)] += n - prev.get((t, f), 0)
            by_rel_new[t] += n - prev.get((t, f), 0)

    since = f"since {prev_date}" if prev_date else "(first report: no earlier snapshot)"
    lines = [f"# PiLight downloads, {today}", ""]
    lines.append(f"**{total} downloads in all**" + (f", **{new} new** {since}." if prev_date else f" {since}."))
    lines += ["", "| System | All time | New |", "|---|---:|---:|"]
    for s in ["Mac", "Windows", "Linux (.deb)", "Linux (AppImage)", "Other"]:
        if s in by_sys:
            lines.append(f"| {s} | {by_sys[s]} | {by_sys_new[s] if prev_date else '–'} |")
    lines += ["", "| Release | All time | New |", "|---|---:|---:|"]
    for t in sorted(by_rel, key=lambda t: [int(x) if x.isdigit() else x for x in t.lstrip("v").split(".")], reverse=True):
        lines.append(f"| {t} | {by_rel[t]} | {by_rel_new[t] if prev_date else '–'} |")
    lines += ["", "Counts are GitHub's, per file; the first 2 of each 0.24.0 file were link checks after publishing.", ""]
    report = "\n".join(lines)
    (d / "downloads-report.md").write_text(report)
    (d / f"report-{today}.md").write_text(report)
    print(report)


if __name__ == "__main__":
    main()
