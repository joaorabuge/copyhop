"""Offline regression checks for project boundaries, keyboard replay and exported reports."""

from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples/git-context"
LOCAL = (EXAMPLE / "release.yml").read_text().replace("push: false", "context: .\n          push: false")
SECOND = LOCAL.replace("push: false", "file: ./docker/prod.Dockerfile\n          push: false")
DOCKER = (EXAMPLE / "Dockerfile").read_text()
PATH = "dist/app.js"


def upload(name, text):
    return {"name": name, "mimeType": "text/plain", "buffer": text.encode()}


def paste(page, tab, text):
    page.locator(f"[data-tab={tab}]").click()
    # Synthetic clipboard data never uses the operator's clipboard.
    page.locator("#source").evaluate("""(field, text) => {
        field.select()
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', text)
        const event = new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData})
        if (!field.dispatchEvent(event)) throw new Error('Paste cancelled')
        field.value = text
        field.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertFromPaste'}))
    }""", text)


def exported(page):
    with page.expect_download() as save:
        page.get_by_role("button", name="Copy report").click()
    assert save.value.suggested_filename == "copyhop-report.txt"
    return save.value.path().read_text("utf-8")


def exercise(browser, asset):
    context = browser.new_context(offline=True, viewport={"width": 1440, "height": 1016})
    # Trigger the real save fallback without touching the system clipboard.
    context.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
        value: {writeText: async () => { throw new Error('permission denied') }}
    })""")
    page = context.new_page()
    events = []
    page.on("pageerror", lambda e: events.append(str(e)))
    page.on("request", lambda r: events.append(r.url) if r.url.startswith(("http:", "https:")) else None)
    page.on("websocket", lambda ws: events.append(ws.url))
    page.on("dialog", lambda dialog: dialog.accept())
    page.goto(asset.as_uri())
    page.set_default_timeout(4000)
    result = page.locator("#result")
    status = result.locator(".status")
    replay = page.get_by_role("button", name="Replay fix")
    undo = page.get_by_role("button", name="Undo")
    for _ in range(40):
        page.keyboard.press("Tab")
        if replay.evaluate("el => el === document.activeElement"):
            break
    expect(replay).to_be_focused()
    page.keyboard.press("Enter")
    expect(undo).to_be_focused()
    assert undo.evaluate("el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'")
    expect(status).to_have_text("Passed")
    expect(result).to_contain_text("final image")
    page.keyboard.press("Enter")
    expect(replay).to_be_focused()
    expect(status).to_have_text("Blocked")
    git = exported(page)
    assert all(t in git for t in ("generated workspace version", "older file at the same path", "final image"))
    print("PASS keyboard replay, undo and stale Git version in report")

    new = page.locator("#new-trace")
    new.click()
    path = page.locator("#path")
    expect(path).to_be_focused()
    picker = page.locator("#files")
    trace = page.locator("[type=submit]")
    summary = page.locator("#inputList")
    binding = page.locator("#dockerPath")
    picker.set_input_files([upload("A.yml", LOCAL), upload("Dockerfile", DOCKER),
                            upload(".dockerignore", "# A only")])
    expect(summary).to_contain_text("A.yml")
    path.fill(PATH)
    trace.click()
    expect(status).to_have_text("Passed")
    picker.set_input_files(upload("B.yml", SECOND))
    expect(summary).to_contain_text("B.yml")
    expect(status).to_have_count(0)
    expect(summary.locator(".retained")).to_have_count(2)
    trace.click()
    expect(status).to_have_text("Unresolved")
    expect(result).to_contain_text("docker/prod.Dockerfile")
    expect(replay).to_have_count(0)
    mixed = exported(page)
    for term in ("B.yml", "Dockerfile · Opened", "Retained from previous workflow (A.yml)", ".dockerignore",
                 "Expected Dockerfile path · docker/prod.Dockerfile", "Build job · image", "Reused path"):
        assert term in mixed, term
    page.locator("#discard").click()
    expect(page.locator("#load")).to_be_focused()
    expect(summary.locator(".retained")).to_have_count(0)
    expect(path).to_have_value(PATH)
    trace.click()
    expect(result).to_contain_text("Missing Dockerfile")
    print("PASS A to B, retention, report and explicit discard")

    picker.set_input_files(upload("prod.Dockerfile", DOCKER))
    expect(binding).to_have_value("prod.Dockerfile")
    expect(summary).to_contain_text("Filename only")
    trace.click()
    expect(status).to_have_text("Unresolved")
    binding.fill("./docker/prod.Dockerfile")
    trace.click()
    expect(status).to_have_text("Passed")
    success = exported(page)
    for term in ("Active Dockerfile path · docker/prod.Dockerfile", "Artifact selector · site", "Path entered",
                 "final image", "direct COPY", "selected steps run"):
        assert term in success, term
    picker.set_input_files(upload("other.Dockerfile.dockerignore", "# unrelated"))
    expect(summary).to_contain_text("other.Dockerfile.dockerignore")
    trace.click()
    expect(status).to_have_text("Unresolved")
    expect(result).to_contain_text("Check the ignore file")
    picker.set_input_files(upload("prod.Dockerfile.dockerignore", "# this build"))
    expect(summary).to_contain_text("prod.Dockerfile.dockerignore")
    trace.click()
    expect(status).to_have_text("Passed")
    paste(page, "dockerfile", DOCKER)
    expect(binding).to_have_value("")
    expect(summary).to_contain_text("Pasted")
    trace.click()
    expect(status).to_have_text("Unresolved")
    binding.fill("docker/prod.Dockerfile")
    trace.click()
    expect(status).to_have_text("Passed")
    paste(page, "workflow", SECOND.replace("Release", "Another"))
    trace.click()
    expect(status).to_have_text("Unresolved")
    expect(summary).to_contain_text("Retained from previous workflow")
    print("PASS nested paths, anonymous paste, explicit binding and same-path workflow replacement")

    new.press("Enter")
    expect(path).to_be_focused()
    expect(path).to_have_value("")
    expect(binding).to_have_value("")
    expect(page.locator("#inputs")).to_be_hidden()
    for tab in ("workflow", "dockerfile", "ignore"):
        page.locator(f"[data-tab={tab}]").click()
        expect(page.locator("#source")).to_have_value("")
    pattern = LOCAL.replace("name: site\n          path: dist/\n      - uses: docker/",
                            "pattern: si*\n          path: dist/\n      - uses: docker/")
    picker.set_input_files([upload("pattern.yml", pattern), upload("Dockerfile", DOCKER)])
    expect(summary).to_contain_text("pattern.yml")
    path.fill(PATH)
    trace.click()
    expect(status).to_have_text("Unresolved")
    expect(result.locator("h2")).to_have_text("Check the download selector")
    expect(result.locator(".summary button")).to_have_text("pattern.yml:20")
    expect(page.locator(".hop[aria-pressed=true] b")).to_have_text("Download")
    expect(page.locator("#preview .highlight")).to_contain_text("pattern: si*")
    assert "Download · unknown" in exported(page)
    for width in (1440, 390, 320):
        page.set_viewport_size({"width": width, "height": 860})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
    assert not events, events
    print("PASS new trace, download selection, report and viewport widths")
    context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.firefox.launch()
        exercise(browser, Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "dist/copyhop.html")
        browser.close()
