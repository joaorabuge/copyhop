"""Optional offline UI checks. Run after npm run build with Python Playwright and Chromium."""

from pathlib import Path
from shutil import which

from playwright.sync_api import expect, sync_playwright


def exercise(page):
    failures = []
    page.on("pageerror", lambda _: failures.append("script error"))
    page.on("request", lambda r: failures.append("network request")
            if not r.url.startswith(("data:", "blob:")) else None)
    page.set_content(Path("dist/copyhop.html").read_text(encoding="utf-8"))
    page.evaluate("document.fonts.ready")
    assert page.evaluate("document.body.scrollWidth <= innerWidth")
    result = page.locator("#result")
    expect(result).to_contain_text("release.yml:22")
    expect(page.locator("#preview .highlight")).to_contain_text("docker/build-push-action")
    expect(page.locator(".hop")).to_have_count(6)

    page.select_option("#example", "Two blockers")
    replay = page.get_by_role("button", name="Replay fix")
    expect(result).to_contain_text("Docker reads the Git snapshot")
    replay.click()
    expect(result).to_contain_text("COPY misses the file")
    replay.click()
    expect(result).to_contain_text("The file reaches COPY")
    page.get_by_role("button", name="Undo").click()
    expect(result).to_contain_text("COPY misses the file")

    # A local import must not reuse the sample path or the replayed workflow.
    files = page.locator("#files")
    files.set_input_files("examples/git-context/Dockerfile")
    expect(result).to_contain_text("Files loaded")
    expect(page.locator("#path")).to_have_value("")
    page.locator("[data-tab=workflow]").click()
    expect(page.locator("#source")).to_have_value("")
    files.set_input_files({"name": "invalid.yml", "mimeType": "text/plain", "buffer": b"bad\xff"})
    expect(result).to_contain_text("Files not loaded")
    expect(page.locator("#source")).to_have_value("")
    expect(page.locator(".hop")).to_have_count(0)
    assert not failures, failures


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=which("chromium"))
    for width, height in [(1440, 1016), (390, 844)]:
        context = browser.new_context(offline=True, viewport={"width": width, "height": height})
        exercise(context.new_page())
        print(f"Chromium {browser.version} at {width}px passed")
        context.close()
    browser.close()
