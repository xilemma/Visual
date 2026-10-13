"""Runs the browser-free frontend unit tests (SceneCore, display sync, presets) under Node's built-in test runner."""
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
TEST_FILES = sorted((ROOT / "tests" / "frontend").glob("*.test.mjs"))


@pytest.mark.skipif(shutil.which("node") is None, reason="Node.js is not installed")
def test_frontend_unit_tests():
    assert TEST_FILES, "no frontend test files found"
    # Explicit file arguments: directory arguments behave differently across Node versions.
    result = subprocess.run(
        ["node", "--test", *map(str, TEST_FILES)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert result.returncode == 0, result.stdout + result.stderr
