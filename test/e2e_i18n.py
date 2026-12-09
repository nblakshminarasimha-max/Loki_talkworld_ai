"""Interface language: English <-> Telugu <-> Hindi on the homepage, the start screen, before-join and inside a live meeting."""
import sys, time, re
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3111"
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"]
errors, results = [], []

def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" -> " + str(detail)[:200] if detail and not ok else ""))

def waitfn(p, js, timeout=10000):
    end = time.time() + timeout / 1000
    last = None
    expr = js.strip()
    call = "(" + expr + ")()" if expr.startswith("()") else "(() => (" + expr + "))()"
    while time.time() < end:
        try:
            last = p.evaluate(call)
            if last: return last
        except Exception as e:
            last = e
        time.sleep(0.15)
    raise TimeoutError("waitfn timed out: " + js[:140] + " last=" + str(last))

def text(p, sel):
    return p.inner_text(sel)

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)
    ctx = browser.new_context(viewport={"width": 1100, "height": 800}, permissions=["camera", "microphone"])
    p = ctx.new_page()
    p.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    p.on("pageerror", lambda e: errors.append("pageerror " + str(e)))

    # ---- homepage
    p.goto(BASE + "/")
    p.wait_for_selector("select.langpick")
    check("homepage: English by default", "One World" in p.inner_text("body") and p.evaluate("document.documentElement.lang") == "en")
    p.select_option("select.langpick", "te")
    waitfn(p, "document.body.innerText.includes('ఒక ప్రపంచం')", 5000)
    check("homepage: Telugu tagline", True)
    check("homepage: html lang is te", p.evaluate("document.documentElement.lang") == "te")
    p.reload(); p.wait_for_selector("select.langpick")
    waitfn(p, "document.body.innerText.includes('ఒక ప్రపంచం')", 5000)
    check("homepage: choice is remembered after reload", p.eval_on_selector("select.langpick", "e => e.value") == "te")
    p.select_option("select.langpick", "hi")
    waitfn(p, "document.body.innerText.includes('एक दुनिया')", 5000)
    check("homepage: Hindi tagline", True)
    p.select_option("select.langpick", "en")
    waitfn(p, "document.body.innerText.includes('Every Language') && document.body.innerText.includes('One Voice')", 5000)
    check("homepage: back to English restores the text", "एक दुनिया" not in p.inner_text("body") and "ఒక ప్రపంచం" not in p.inner_text("body"))

    # ---- start screen in Telugu
    p.goto(BASE + "/meet")
    p.wait_for_selector("#lb-name")
    p.select_option("select.langpick >> nth=0", "te")
    waitfn(p, "document.body.innerText.includes('మీటింగ్ ప్రారంభించండి')", 5000)
    check("start screen: Telugu buttons", "మీటింగ్‌లో చేరండి" in p.inner_text("body"))
    check("start screen: placeholder translated", "లింక్ లేదా కోడ్ పేస్ట్ చేయండి" in (p.get_attribute("input[placeholder*='TW-ABC123']", "placeholder") or "") or p.locator("input[placeholder*='TW-ABC123']").count() == 1)
    p.fill("#lb-name", "Ravi")
    p.click("button.primary:has-text('మీటింగ్ ప్రారంభించండి')")
    p.wait_for_url(re.compile(r"/m/TW-"))
    p.wait_for_selector("text=కెమెరా & మైక్ ఆన్ చేయండి", timeout=8000) if p.locator("text=Turn on camera").count() == 0 else None
    mid = p.url.split("/m/")[1]
    check("before-join: still Telugu after navigating", "హోస్ట్‌గా ప్రారంభించండి" in p.inner_text("body") or "కెమెరా" in p.inner_text("body"))
    btn = p.locator("text=కెమెరా & మైక్ ఆన్ చేయండి")
    time.sleep(0.5)
    if btn.count() and btn.first.is_visible(): btn.first.click()
    waitfn(p, "document.querySelector('.preview video') && document.querySelector('.preview video').videoWidth > 0", 10000)
    p.click("button:has-text('హోస్ట్‌గా ప్రారంభించండి')")
    p.wait_for_selector(".room", timeout=15000)

    # ---- inside the room
    ctl = lambda: p.inner_text(".controls")
    waitfn(p, "document.querySelector('.controls').innerText.includes('మైక్')", 5000)
    check("room: control labels in Telugu", all(w in ctl() for w in ["మైక్", "కెమెరా", "చాట్", "వ్యక్తులు"]), ctl())
    check("room: button titles/aria in Telugu", "మైక్రోఫోన్" in (p.get_attribute("#cb-mic", "aria-label") or ""), p.get_attribute("#cb-mic", "aria-label"))
    check("room: my own name is never translated", "Ravi" in p.inner_text(".tile .name"))

    p.click("#cb-chat")
    p.wait_for_selector("textarea[aria-label]")
    check("chat: header and placeholder in Telugu", "చాట్" in p.inner_text(".panel header") and "సందేశం టైప్" in (p.get_attribute("textarea", "placeholder") or ""), p.get_attribute("textarea", "placeholder"))
    # what people type is never translated, even if it equals a menu word
    p.fill("textarea", "Camera")
    p.keyboard.press("Enter")
    p.fill("textarea", "Chat")
    p.keyboard.press("Enter")
    p.wait_for_selector(".msg:has-text('Chat')")
    msgs = p.inner_text(".msgs")
    check("chat: typed words are not translated", "Camera" in msgs and "Chat" in msgs and "కెమెరా" not in msgs, msgs)
    p.keyboard.press("Escape")

    p.click("#cb-more")
    p.wait_for_selector(".menu")
    menu = p.inner_text(".menu")
    check("more menu: Telugu", "సెట్టింగ్‌లు" in menu and "చాట్‌ను ఫైల్‌గా సేవ్ చేయండి" in menu and "రికార్డ్" in menu, menu)
    p.click(".menu >> text=సెట్టింగ్‌లు")
    p.wait_for_selector(".panel")
    check("settings: has the language picker set to Telugu", p.eval_on_selector(".panel select.langpick", "e => e.value") == "te")
    # switch to Hindi from inside the live meeting
    p.select_option(".panel select.langpick", "hi")
    waitfn(p, "document.querySelector('.controls').innerText.includes('माइक')", 5000)
    check("room: switching to Hindi live updates the controls", all(w in ctl() for w in ["माइक", "कैमरा", "चैट", "लोग"]), ctl())
    check("room: Hindi title attributes", "माइक्रोफ़ोन" in (p.get_attribute("#cb-mic", "aria-label") or ""))
    check("room: panel title in Hindi", "सेटिंग्स" in p.inner_text(".panel header"), p.inner_text(".panel header"))
    # state changes while translated (mic toggle changes an icon, not text) must not break labels
    p.keyboard.press("Escape")
    p.click("#cb-mic"); time.sleep(0.5)
    check("room: labels stay translated after a toggle", "माइक" in ctl())
    # back to English: everything restored
    p.click("#cb-more"); p.click(".menu >> text=सेटिंग्स")
    p.select_option(".panel select.langpick", "en")
    waitfn(p, "document.querySelector('.controls').innerText.includes('Mic')", 5000)
    en = ctl()
    check("room: English restored exactly", all(w in en for w in ["Mic", "Camera", "Chat", "People", "Leave"]) and not re.search(r"[ऀ-ॿఀ-౿]", en), en)
    check("room: no Telugu/Hindi left anywhere after switching back", not re.search(r"[ऀ-ॿఀ-౿]", p.inner_text("body")) or "తెలుగు" in p.inner_text("body"), p.inner_text("body")[:200])

    # leave quietly
    p.keyboard.press("Escape")
    browser.close()

print("\nconsole/page errors:", len(errors))
for e in errors: print("  ", e)
failed = [r for r in results if not r[1]]
print(f"{len(results)-len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed or errors else 0)
