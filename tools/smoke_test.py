"""Дымовой тест: открываем каждый пример в браузере и проверяем, что что-то отрисовалось."""
import sys, os, json
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5173/"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/tmp/smoke"
os.makedirs(OUT, exist_ok=True)

SAMPLES = [
    ("Деталь: опорная плита", "detail"),
    ("План этажа", "plan"),
    ("Кронштейн (STL)", "stl"),
    ("Кронштейн (glTF)", "glb"),
    ("Сборка STEP", "step"),
    ("DWG-чертёж", "dwg"),
]

errors = []
with sync_playwright() as p:
    browser = p.chromium.launch(args=[
        "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
    ])
    page = browser.new_page(viewport={"width": 1500, "height": 940}, device_scale_factor=1)
    page.on("console", lambda m: errors.append(f"[{m.type}] {m.text}") if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: errors.append(f"[pageerror] {e}"))
    page.goto(URL, wait_until="networkidle")
    page.wait_for_timeout(1200)
    page.screenshot(path=f"{OUT}/00-empty.png")

    for title, slug in SAMPLES:
        page.click("#btn-samples")
        page.wait_for_selector(".modal[open] .sample-card", timeout=5000)
        page.click(f".sample-card:has-text('{title}')")
        # ждём, пока исчезнет оверлей загрузки
        try:
            page.wait_for_function("() => document.querySelector('#overlay').hidden", timeout=60000)
        except Exception as e:
            print(f"{slug}: overlay не скрылся — {e}")
        page.wait_for_timeout(2500)
        status = page.inner_text("#statusbar")
        inspector = page.inner_text("#inspector-body")[:400].replace("\n", " | ")
        canvas = page.evaluate("""() => {
            const c = document.querySelector('.canvas-host canvas');
            return c ? {w: c.width, h: c.height} : null;
        }""")
        print(f"--- {slug}: canvas={canvas}\n    status: {status}\n    inspector: {inspector}")
        page.screenshot(path=f"{OUT}/{slug}.png")

    browser.close()

print("\n=== console errors/warnings ===")
for e in errors:
    print(e[:400])
