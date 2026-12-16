"""Verify the shipped bytes, then open a renamed, isolated copy offline in Firefox."""

import hashlib
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


def verify_asset(asset):
    digest = hashlib.sha256(asset.read_bytes()).hexdigest()
    checksum = asset.with_name(asset.name + ".sha256")
    assert checksum.read_text("ascii") == f"{digest}  {asset.name}\n", "Checksum mismatch"
    readme = (Path(__file__).resolve().parents[1] / "README.md").read_text("utf-8")
    assert digest in readme.splitlines(), "Digest missing from README"
    print(f"Verified {digest}  {asset.name}")


def check_stop(page, state, line, action, diagnosis):
    result = page.locator("#result")
    expect(result.locator(".status")).to_have_text(state)
    expect(result.locator(".summary button")).to_have_text(f"release.yml:{line}")
    expect(result).to_contain_text(diagnosis)
    expect(page.locator("#preview .highlight")).to_contain_text(action)
    steps = page.locator(".hop")
    expect(steps).to_have_count(6)
    for index, status in enumerate(["Passed"] * 3 + [state, "Skipped", "Skipped"]):
        expect(steps.nth(index)).to_have_attribute("aria-label", re.compile(f", {status},"))
    expect(steps.nth(3)).to_have_attribute("aria-pressed", "true")
    print(f"{state} at release.yml:{line} · {diagnosis}")


def exercise(browser, asset):
    # No server, mocks, injected HTML, local storage or sibling assets.
    context = browser.new_context(offline=True, viewport={"width": 1440, "height": 1016})
    events = []
    context.on("request", lambda r: events.append(r.url) if r.url != asset.as_uri() else None)
    page = context.new_page()
    page.on("pageerror", lambda e: events.append(str(e)))
    page.on("websocket", lambda ws: events.append(ws.url))
    page.goto(asset.as_uri())
    assert page.url == asset.as_uri() and not page.evaluate("navigator.onLine")
    page.evaluate("document.fonts.ready")
    replay = page.get_by_role("button", name="Replay fix")
    check_stop(page, "Blocked", 22, "docker/build-push-action@", "Docker reads the Git snapshot")
    replay.click()
    expect(page.locator("#result .status")).to_have_text("Passed")
    page.get_by_role("button", name="Undo").click()
    expect(page.locator("#result .status")).to_have_text("Blocked")

    expect(page.locator("#example")).to_have_value("Git context")
    page.select_option("#example", "Late checkout")
    check_stop(page, "Blocked", 21, "actions/checkout@", "Checkout can clear the download")
    expect(page.locator("#source")).to_have_value(re.compile(r"\bcontext: \.\n"))
    expect(replay).to_have_count(0)

    page.select_option("#example", "Pinned action")
    pin = "docker/build-push-action@263435318d21b8e681c14492fe198d362a7d2c83"
    check_stop(page, "Unresolved", 22, pin, "Keep any commit pin intact")
    expect(replay).to_have_count(0)
    assert not re.search(r"@v\d|switch to a tag", page.locator("#result").inner_text(), re.I)
    resources = page.evaluate("performance.getEntriesByType('resource').map(e => e.name)")
    assert not [url for url in resources if not url.startswith("data:")]
    assert not events, events
    print(f"Firefox {browser.version} · local file · offline · no external page requests")
    context.close()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Pass the release HTML path with the .sha256 file beside it.")
    source = Path(sys.argv[1])
    verify_asset(source)
    with TemporaryDirectory(prefix="Copyhop QA ") as tmp, sync_playwright() as pw:
        isolated = Path(tmp).resolve() / "Portable copy #1 – offline.html"
        isolated.write_bytes(source.read_bytes())
        browser = pw.firefox.launch()
        exercise(browser, isolated)
        browser.close()
