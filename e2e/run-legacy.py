"""既存の Python テストを、それぞれ独立したプロセスで実行する。"""

import os
from pathlib import Path
import subprocess
import sys

from playwright.sync_api import sync_playwright


def main():
    root = Path(__file__).resolve().parents[1]
    env = dict(os.environ)
    if not env.get("CHROMIUM_PATH"):
        with sync_playwright() as playwright:
            env["CHROMIUM_PATH"] = playwright.chromium.executable_path
    if not Path(env["CHROMIUM_PATH"]).is_file():
        print("Chromium が見つかりません。e2e/README.md を確認してください。", file=sys.stderr)
        return 1

    scripts = sorted((root / "tests").glob("*.py"))
    failed = []
    for script in scripts:
        print(f"\n--- {script.name} ---", flush=True)
        result = subprocess.run(
            [sys.executable, "-X", "utf8", "-B", str(script)], cwd=root, env=env
        )
        if result.returncode:
            failed.append(script.name)
    print(f"Python: {len(scripts) - len(failed)}/{len(scripts)} 本成功", flush=True)
    if failed:
        print("失敗: " + ", ".join(failed), file=sys.stderr)
    return int(bool(failed) or not scripts)


if __name__ == "__main__":
    raise SystemExit(main())
