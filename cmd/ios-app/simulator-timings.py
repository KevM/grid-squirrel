#!/usr/bin/env python3
"""Summarize Xcode's test action without publishing test names or device logs."""
import json
import os
import subprocess
import sys
import time


def sections(log):
    yield log
    for child in log.get("subsections", []):
        yield from sections(child)


def timings(log, started):
    phases = {
        "Install": "Installing built products",
        "Host launch before tests": "Launching PWUsageTests",
        "Diagnostics": "Collecting diagnostics",
    }
    first = min((item["startTime"] for item in sections(log)
                 if item.get("title", "").startswith("Run test suite ") and "startTime" in item),
                default=None)
    if first is not None:
        yield "Time to first suite", first - started
    if "startTime" in log:
        yield "Pre-action setup", log["startTime"] - started
    for name, prefix in phases.items():
        durations = []
        for item in sections(log):
            if not item.get("title", "").startswith(prefix) or "duration" not in item:
                continue
            duration = item["duration"]
            # Xcode can keep the launch section open until the test host exits.
            if name != "Diagnostics":
                if first is None or "startTime" not in item or item["startTime"] >= first:
                    continue
                duration = min(duration, first - item["startTime"])
            durations.append(duration)
        yield name, sum(durations) if durations else None


def main(bundle, test_started):
    started = time.monotonic()
    raw = subprocess.check_output(
        ["xcrun", "xcresulttool", "get", "log", "--type", "action", "--compact", "--path", bundle],
        timeout=15, stderr=subprocess.DEVNULL,
    )
    values = list(timings(json.loads(raw), test_started))
    values.append(("Timing report", time.monotonic() - started))
    line = "Simulator · " + " · ".join(
        f"{label} {seconds:.3f}s" if seconds is not None else f"{label} unavailable"
        for label, seconds in values
    )
    print(line)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            print(line, file=summary)


if __name__ == "__main__":
    try:
        main(sys.argv[1], float(sys.argv[2]))
    except (OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError):
        print("Simulator action timings unavailable", file=sys.stderr)
