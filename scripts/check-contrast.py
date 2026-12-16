"""After npm run build, run with Python Playwright and Chromium (or pass --firefox)."""

from pathlib import Path
import re
from shutil import which
import sys

from playwright.sync_api import sync_playwright


def rgb(value, background=(255, 255, 255)):
    r, g, b, *alpha = map(float, re.findall(r"[\d.]+", value))
    opacity = alpha[0] if alpha else 1
    return tuple(c * opacity + bg * (1 - opacity) for c, bg in zip((r, g, b), background))


def luminance(color):
    def linear(channel):
        c = channel / 255
        return c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4
    return sum(linear(c) * w for c, w in zip(color, (.2126, .7152, .0722)))


def contrast(fg, bg, opacity=1):
    base = rgb(bg)
    text = rgb(fg, base)
    mixed = [x * opacity + y * (1 - opacity) for x, y in zip(text, base)]
    hi, lo = sorted((luminance(mixed), luminance(base)), reverse=True)
    return (hi + .05) / (lo + .05)


def exercise(page):
    errors = []
    ratios = {}
    page.on("pageerror", lambda _: errors.append("script error"))
    page.on("request", lambda r: errors.append("network request")
            if not r.url.startswith(("data:", "blob:")) else None)
    page.set_content(Path("dist/copyhop.html").read_text(encoding="utf-8"))
    page.evaluate("document.fonts.ready")

    def check(name, selector, background, prop="color", pseudo=None, minimum=4.5):
        fg, opacity, bg = page.locator(selector).first.evaluate("""(el, [target, prop, pseudo]) => {
          const s = getComputedStyle(el, pseudo)
          const bg = target ? getComputedStyle(document.querySelector(target)) : s
          return [s[prop], Number(s.opacity), bg.backgroundColor]
        }""", [background, prop, pseudo])
        ratio = ratios[name] = contrast(fg, bg, opacity)
        if ratio < minimum:
            errors.append(f"{name} {ratio:.2f} < {minimum}")

    check("primary", "form .primary", "form .primary")
    check("blocked", ".status", "#result")
    check("badge", ".hop.pass .badge", ".hop.pass .badge", minimum=3)
    check("path", "#path", ".file")
    check("code", "#preview .highlight", "#preview .highlight")
    check("editor selection", "#source", None, pseudo="::selection")
    check("line numbers", "#gutter", ".editor")
    check("picker", "#example", "#example")
    check("border", ".file", "html", "borderTopColor", minimum=3)
    # Tab, rather than calling focus(), to exercise the browser's focus-visible behavior.
    focused = set()
    for _ in range(35):
        page.keyboard.press("Tab")
        focus = page.evaluate("""() => {
          const e = document.activeElement
          if (e === document.body) return null
          const t = e.id === 'path' ? e.closest('.file') : e
          const name = e.id || e.dataset.tab || e.tagName
          const s = getComputedStyle(t), r = t.getBoundingClientRect()
          const out = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset)
          let bg, clipped = false
          for (let p = t.parentElement; p; p = p.parentElement) {
            const ps = getComputedStyle(p), b = p.getBoundingClientRect()
            if (!bg && ps.backgroundColor !== 'rgba(0, 0, 0, 0)') bg = ps.backgroundColor
            if (ps.overflow === 'hidden' && (r.left-out < b.left || r.right+out > b.right ||
                r.top-out < b.top || r.bottom+out > b.bottom)) clipped = true
          }
          return [name, s.outlineColor, bg, parseFloat(s.outlineWidth), clipped]
        }""")
        if not focus:
            break
        name, color, background, width, clipped = focus
        focused.add(name)
        ratio = contrast(color, background)
        ratios["focus"] = min(ratios.get("focus", 21), ratio)
        if ratio < 3 or width < 2 or clipped:
            errors.append(f"{name} focus {ratio:.2f}, width {width}, clipped {clipped}")
        if name == "settings":
            break
    missing = {"example", "path", "workflow", "source", "settings"} - focused
    if missing:
        errors.append(f"missed keyboard targets {missing}")
    page.select_option("#example", "Working route")
    check("passed", ".status", "#result")
    page.locator(".hop").first.hover()
    page.wait_for_timeout(200)
    check("hover", ".hop code", ".hop code")
    page.select_option("#example", "Blank inputs")
    page.wait_for_timeout(200)  # Buttons transition to the disabled colour over 150 ms.
    check("disabled", "#save", "html")
    check("placeholder", "#path", ".file", pseudo="::placeholder")
    check("editor placeholder", "#source", ".editor", pseudo="::placeholder")
    print(" · ".join(f"{key} {value:.2f}" for key, value in ratios.items()))
    return errors


with sync_playwright() as pw:
    browser = (pw.firefox.launch() if "--firefox" in sys.argv
               else pw.chromium.launch(executable_path=which("chromium")))
    failures = []
    for width in (1440, 390):
        context = browser.new_context(offline=True, viewport={"width": width, "height": 940})
        print(browser.browser_type.name, browser.version, width)
        failures.extend(exercise(context.new_page()))
        context.close()
    browser.close()
    if failures:
        raise SystemExit("\n".join(sorted(set(failures))))
