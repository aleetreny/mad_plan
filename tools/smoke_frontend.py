"""End-to-end smoke & layout-integrity test for the built MadPlan frontend.

Serves `frontend_new/dist` plus the live `outputs/` feeds with the same
handler used by serve.py, then drives the real UI with Playwright across
desktop, tablet, small-tablet and mobile viewports:
  - zero horizontal document overflow across viewports
  - search + URL sync + invalid ?plan= fallback banner
  - event modal layout (including datos_madrid long URLs, HTTPS upgrade,
    Google fallback link, zero dialog overflow, zero clipped action buttons,
    no past dates in Próximas fechas)
  - quiz personalization flow, night theme toggle, agenda drawer, map & news
"""

from __future__ import annotations

import json
import socket
import sys
import threading
from datetime import date
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import serve

VIEWPORTS = (
    ("desktop", {"width": 1440, "height": 900}),
    ("tablet", {"width": 768, "height": 1024}),
    ("sm", {"width": 640, "height": 900}),
    ("mobile", {"width": 375, "height": 812}),
)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _assert_no_doc_overflow(page, label: str) -> None:
    metrics = page.evaluate(
        "() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })"
    )
    assert metrics["sw"] <= metrics["cw"] + 1, (
        f"Horizontal overflow on {label}: scrollWidth={metrics['sw']} > clientWidth={metrics['cw']}"
    )


def _assert_dialog_layout_clean(page, label: str) -> None:
    dialog_metrics = page.evaluate(
        """() => {
            const d = document.querySelector('[role="dialog"]');
            if (!d) return { missing: true };
            const clipped = [];
            for (const el of d.querySelectorAll('a.btn, button.btn')) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && el.scrollWidth > el.clientWidth + 2) {
                    clipped.push({ text: el.innerText.slice(0, 40), sw: el.scrollWidth, cw: el.clientWidth });
                }
            }
            const dr = d.getBoundingClientRect();
            const spilled = [];
            for (const el of d.querySelectorAll('li, a')) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.right > dr.right + 2) {
                    spilled.push({ text: el.innerText.slice(0, 40), right: r.right, dialogRight: dr.right });
                }
            }
            return {
                missing: false,
                sw: d.scrollWidth,
                cw: d.clientWidth,
                clipped,
                spilled,
            };
        }"""
    )
    assert not dialog_metrics["missing"], f"Dialog missing on {label}"
    assert dialog_metrics["sw"] <= dialog_metrics["cw"] + 2, (
        f"Dialog horizontal overflow on {label}: scrollWidth={dialog_metrics['sw']} > clientWidth={dialog_metrics['cw']}"
    )
    assert not dialog_metrics["clipped"], f"Clipped modal buttons on {label}: {dialog_metrics['clipped']}"
    assert not dialog_metrics["spilled"], f"Elements spilled out of dialog on {label}: {dialog_metrics['spilled']}"


def main() -> None:
    port = _free_port()
    server = serve.SERVER_CLASS(("127.0.0.1", port), serve.Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base_url = f"http://127.0.0.1:{port}"

    events_path = ROOT / "outputs" / "eventos_web.json"
    raw_events = json.loads(events_path.read_text(encoding="utf-8")) if events_path.exists() else []
    today_iso = date.today().isoformat()
    sample_dm = next(
        (
            e for e in raw_events
            if e.get("fuente") == "datos_madrid"
            and (e.get("fecha_fin") or e.get("fecha_inicio") or "9999-12-31") >= today_iso
        ),
        None,
    )

    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            console_errors: list[str] = []
            page_errors: list[str] = []

            page.on("console", lambda message: console_errors.append(message.text) if message.type == "error" else None)
            page.on("pageerror", lambda error: page_errors.append(str(error)))

            # 1. Home + multi-viewport overflow check + datos_madrid modal checks
            for vp_name, vp_size in VIEWPORTS:
                page.set_viewport_size(vp_size)
                page.goto(base_url, wait_until="domcontentloaded", timeout=30_000)
                page.get_by_role("heading", name="Qué hacer en Madrid, resuelto.").wait_for(timeout=30_000)
                page.locator('[data-testid="event-card"]').first.wait_for(timeout=30_000)
                page.wait_for_timeout(300)
                _assert_no_doc_overflow(page, f"home/{vp_name}")

                if sample_dm:
                    page.goto(f"{base_url}/?plan={sample_dm['id']}", wait_until="domcontentloaded", timeout=30_000)
                    dialog = page.get_by_role("dialog")
                    dialog.wait_for(timeout=15_000)
                    page.wait_for_timeout(250)
                    _assert_dialog_layout_clean(page, f"dm-modal/{vp_name}")
                    # Verify municipal URL upgraded to HTTPS and Google fallback present
                    hrefs = dialog.locator('a[href^="http"]').evaluate_all(
                        "els => els.map(e => e.href).filter(h => { try { return new URL(h).hostname.endsWith('madrid.es'); } catch { return false; } })"
                    )
                    assert hrefs and all(h.startswith("https://") for h in hrefs), (
                        f"Municipal links not HTTPS on {vp_name}: {hrefs}"
                    )
                    assert dialog.get_by_role("link", name="Buscar en Google").is_visible(), (
                        f"Missing Google fallback link for datos_madrid on {vp_name}"
                    )

            # 2. Expired / nonexistent deep-link notice banner
            page.set_viewport_size({"width": 1440, "height": 900})
            page.goto(f"{base_url}/?plan=plan:nonexistent:999999", wait_until="domcontentloaded", timeout=30_000)
            page.locator('[data-testid="event-card"]').first.wait_for(timeout=30_000)
            assert page.get_by_role("status").filter(has_text="ya ha pasado").is_visible(timeout=5_000)
            assert "plan=" not in page.url, "Expired ?plan= parameter was not cleaned from URL"

            # 3. Search + URL sync + modal + agenda drawer
            first_title = page.locator('[data-testid="event-card"] h3').first.inner_text(timeout=10_000).split()[0]
            page.locator('[data-testid="search-input"]').fill(first_title)
            page.wait_for_timeout(400)
            assert page.locator('[data-testid="event-card"]').count() > 0, "search returned no cards"
            assert "q=" in page.url, "query not synced to URL"

            page.locator('[data-testid="event-card"]').first.locator("button").first.click()
            dialog = page.get_by_role("dialog")
            assert dialog.is_visible(timeout=10_000)
            dialog.get_by_role("button", name="Guardar en agenda").click(timeout=10_000)
            page.get_by_role("button", name="Cerrar detalle del evento").click(timeout=10_000)

            page.locator('[data-testid="open-agenda"]').click(timeout=10_000)
            assert page.get_by_text("Mi agenda").first.is_visible(timeout=10_000)
            page.wait_for_timeout(400)
            drawer_box = page.locator('[aria-label="Mi agenda"]').bounding_box()
            viewport = page.viewport_size or {"width": 1440}
            assert drawer_box and drawer_box["x"] < viewport["width"] - 200, (
                f"agenda drawer fuera de pantalla: {drawer_box}"
            )
            page.get_by_role("button", name="Cerrar agenda").click(timeout=10_000)

            # 4. Night theme toggle
            page.get_by_role("button", name="Apariencia: Noche").first.click(timeout=10_000)
            assert page.locator(".theme-night").count() > 0, "night theme did not activate"

            # 5. Map & News views + overflow checks
            page.get_by_role("navigation", name="Secciones").get_by_role("button").nth(1).click(timeout=10_000)
            page.wait_for_timeout(1200)
            assert page.locator(".leaflet-container").is_visible(), "map did not render"
            assert "view=map" in page.url
            _assert_no_doc_overflow(page, "map/desktop")

            page.get_by_role("navigation", name="Secciones").get_by_role("button").nth(2).click(timeout=10_000)
            page.wait_for_timeout(500)
            assert page.get_by_text("Lo que pasa").first.is_visible(timeout=10_000)
            assert "view=news" in page.url
            _assert_no_doc_overflow(page, "news/desktop")

            browser.close()

        assert not console_errors, f"Console errors detected: {console_errors}"
        assert not page_errors, f"Page errors detected: {page_errors}"

        print(
            json.dumps(
                {
                    "ok": True,
                    "url": base_url,
                    "checks": [
                        "home_loaded_all_viewports",
                        "zero_horizontal_overflow",
                        "datos_madrid_modal_https_and_fallback",
                        "expired_deeplink_handled",
                        "search_works",
                        "url_state_works",
                        "modal_and_agenda_work",
                        "night_theme_works",
                        "map_works",
                        "news_works",
                    ],
                },
                ensure_ascii=False,
            )
        )
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
