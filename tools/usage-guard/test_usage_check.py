import json, os, stat, subprocess, sys, tempfile, unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "usage_check.py")

def run(five=None, week=None, raw=None):
    with tempfile.TemporaryDirectory() as d:
        if raw is None:
            w = {}
            if five is not None: w["five_hour"] = {"utilization": five, "resetsAt": 1000}
            if week is not None: w["seven_day"] = {"utilization": week, "resetsAt": 2000}
            raw = json.dumps({"type": "rate_limit_event", "rate_limit_info": {"unifiedWindows": w}})
        fake = os.path.join(d, "claude")
        with open(fake, "w") as f:
            f.write("#!/bin/sh\ncat <<'END'\n" + raw + "\nEND\n")
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
        env = dict(os.environ, PATH=d + os.pathsep + os.environ["PATH"])
        p = subprocess.run([sys.executable, SCRIPT], capture_output=True, text=True, env=env, timeout=30)
        return p.returncode, json.loads(p.stdout)

class UsageCheck(unittest.TestCase):
    def test_plenty_left_is_go(self):
        code, out = run(0.20, 0.30)
        self.assertEqual((code, out["verdict"], out["fiveHour"], out["week"]), (0, "go", 0.20, 0.30))

    def test_no_new_helpers_from_75_percent(self):
        self.assertEqual(run(0.75, 0.30)[1]["verdict"], "no-new-work")
        self.assertEqual(run(0.74, 0.30)[1]["verdict"], "go")

    def test_stop_from_85_percent_keeps_room_under_90(self):
        code, out = run(0.85, 0.30)
        self.assertEqual((code, out["verdict"]), (2, "stop"))

    def test_weekly_window_counts_too(self):
        self.assertEqual(run(0.10, 0.85)[1]["verdict"], "no-new-work")
        self.assertEqual(run(0.10, 0.88)[1]["verdict"], "stop")

    def test_unreadable_usage_starts_nothing(self):
        for raw in ("not json", json.dumps({"type": "result"})):
            code, out = run(raw=raw)
            self.assertEqual((code, out["verdict"]), (3, "unknown"))

    def test_missing_five_hour_window_is_unknown(self):
        self.assertEqual(run(None, 0.10)[1]["verdict"], "unknown")

    def test_says_when_each_window_resets(self):
        out = run(0.20, 0.30)[1]
        self.assertEqual((out["resetsAt"], out["weekResetsAt"]), (1000, 2000))

if __name__ == "__main__":
    unittest.main()
