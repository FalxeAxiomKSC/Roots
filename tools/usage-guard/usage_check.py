#!/usr/bin/env python3
"""Report how full the Claude plan's usage windows are, and whether agents may go on.

The goal is to leave at least 10% of the plan free for the owner. Work already under
way keeps spending after a check, so the limits here sit below 90%.

Exit code: 0 go, 1 start no new helpers, 2 save and stop, 3 usage could not be read.
It makes one very small Claude request, which is how the figures are obtained.
"""
import json
import subprocess
import sys
import tempfile

# (start no new helpers, save and stop) as a share of each window
LIMITS = {"five_hour": (0.75, 0.85), "seven_day": (0.85, 0.88)}
VERDICTS = {0: "go", 1: "no-new-work", 2: "stop", 3: "unknown"}
COMMAND = ["claude", "-p", "Reply with OK", "--model", "haiku", "--max-turns", "1",
           "--tools", "", "--output-format", "stream-json", "--verbose"]


def read_windows():
    with tempfile.TemporaryDirectory() as empty:
        done = subprocess.run(COMMAND, cwd=empty, stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=60)
    for line in done.stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if isinstance(event, dict) and event.get("type") == "rate_limit_event":
            return event["rate_limit_info"]["unifiedWindows"]
    return {}


def main():
    try:
        windows = read_windows()
        used = {name: float(windows[name]["utilization"]) for name in LIMITS if name in windows}
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        windows, used = {}, {}
    if "five_hour" not in used:
        code = 3
    else:
        code = max(2 if value >= LIMITS[name][1] else 1 if value >= LIMITS[name][0] else 0
                   for name, value in used.items())
    print(json.dumps({"verdict": VERDICTS[code], "fiveHour": used.get("five_hour"),
                      "week": used.get("seven_day"),
                      "resetsAt": windows.get("five_hour", {}).get("resetsAt"),
                      "weekResetsAt": windows.get("seven_day", {}).get("resetsAt")}))
    return code


if __name__ == "__main__":
    sys.exit(main())
