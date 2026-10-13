"""The detached display page, its modules and the controller page must be served consistently by the static mount."""
import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ndstudio.main import FRONTEND_DIR, app

client = TestClient(app)

JS_MODULES = sorted(path.name for path in (FRONTEND_DIR / "js").glob("*.js"))


def _import_map(html: str) -> dict:
    match = re.search(r'<script type="importmap">(.*?)</script>', html, re.S)
    assert match, "page has no import map"
    return json.loads(match.group(1))


def test_display_page_is_served_with_its_entry_module():
    r = client.get("/display.html")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/html")
    assert '<script type="module" src="/js/display.js"></script>' in r.text
    assert 'id="viewer-canvas"' in r.text


def test_display_and_controller_pages_share_the_same_import_map():
    # display.html duplicates index.html's import map (no build step), so they must not drift apart.
    display = client.get("/display.html").text
    controller = client.get("/").text
    assert _import_map(display) == _import_map(controller)


def test_controller_page_has_the_view_controls():
    html = client.get("/").text
    for element_id in ("detach-btn", "viewer-detached", "reattach-btn", "toggle-left-btn", "toggle-right-btn",
                       "focus-view-btn", "focus-exit-btn", "left-resizer", "right-resizer"):
        assert f'id="{element_id}"' in html


@pytest.mark.parametrize("name", JS_MODULES)
def test_frontend_modules_are_served_as_uncached_javascript(name):
    r = client.get(f"/js/{name}")
    assert r.status_code == 200
    assert "javascript" in r.headers["content-type"]
    assert r.headers["cache-control"] == "no-cache"


def test_every_relative_import_resolves_to_a_served_module():
    for path in (FRONTEND_DIR / "js").glob("*.js"):
        for target in re.findall(r'from "(\./[^"]+)"', Path(path).read_text(encoding="utf-8")):
            assert (FRONTEND_DIR / "js" / target).is_file(), f"{path.name} imports missing {target}"


def test_display_page_exists_alongside_new_modules():
    for name in ("scene-core.js", "display-protocol.js", "display-endpoint.js", "display-host.js", "display.js", "layout.js"):
        assert name in JS_MODULES
