"""Live translation in a real browser: consent first, translated captions, original words, chat Translate button,
automatic chat translation (never for private messages), read-aloud with echo guard, quota handling, switching off.

Self-contained: starts a mock translation service and the TalkWorld server itself (no real provider is called).
A fake speech engine (SpeechRecognition + speechSynthesis) is injected so the test can "speak" and "listen".
Usage: python3 test/e2e_translate.py [port]"""
import sys, time, re, os, json, subprocess, urllib.request, shutil
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 3112
MOCK = PORT + 87
BASE = f"http://127.0.0.1:{PORT}"
DATA = "/tmp/twdata-translate"
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"]
errors, results = [], []
PRIVATE = "PRIVATE-NOTE-123"

FAKE_SPEECH = """
(() => {
  class FakeSR {
    constructor() { window.__sr = this; this.started = false; }
    start() { this.started = true; }
    stop() { this.started = false; }
    emit(text, final) { const r = [{ transcript: text }]; r.isFinal = !!final; this.onresult({ resultIndex: 0, results: [r] }); }
  }
  window.SpeechRecognition = FakeSR;
  window.webkitSpeechRecognition = FakeSR;
  window.__spoken = [];
  window.SpeechSynthesisUtterance = function (text) { this.text = text; this.lang = ''; };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
    getVoices() { return [{ lang: 'en-US' }, { lang: 'te-IN' }]; },
    cancel() {},
    speak(u) { window.__spoken.push({ text: u.text, lang: u.lang }); setTimeout(() => u.onstart && u.onstart(), 0); setTimeout(() => u.onend && u.onend(), 700); },
  } });
})();
"""

def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" -> " + str(detail)[:300] if detail and not ok else ""))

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

def get_json(url):
    with urllib.request.urlopen(url, timeout=5) as r:
        return json.loads(r.read().decode())

STARTUP_REQUESTS = {"n": 0}

def mock_state():
    """What the fake translation service has seen from meetings. The server's own start-up key check (the fixed word "Hello") is not counted."""
    s = get_json(f"http://127.0.0.1:{MOCK}/_state")
    skip = STARTUP_REQUESTS["n"]
    return {**s, "count": s["count"] - skip, "seen": s["seen"][skip:]}

def user(browser, label):
    ctx = browser.new_context(viewport={"width": 1100, "height": 760}, permissions=["camera", "microphone"])
    ctx.add_init_script(FAKE_SPEECH)
    p = ctx.new_page()
    p.on("console", lambda m: errors.append(f"[{label}] {m.text}") if m.type == "error" else None)
    p.on("pageerror", lambda e: errors.append(f"[{label}] pageerror {e}"))
    return ctx, p

def media_on(p):
    btn = p.locator("text=Turn on camera & mic")
    time.sleep(0.5)
    if btn.count() and btn.first.is_visible():
        btn.first.click()
    waitfn(p, "document.querySelector('.preview video') && document.querySelector('.preview video').videoWidth > 0", 10000)

def more_text(p):
    p.click("#cb-more")
    t = p.inner_text(".menu")
    p.keyboard.press("Escape")
    time.sleep(0.2)
    return t

def more_click(p, text):
    p.click("#cb-more")
    p.click(f".menu >> text={text}")

def open_chat(p):
    if not p.locator("textarea[aria-label='Message']").count():
        p.click("#cb-chat")
    p.wait_for_selector("textarea[aria-label='Message']", timeout=5000)

def send(p, text, to=None):
    open_chat(p)
    if to is not None:
        p.select_option("select[aria-label='Send to']", label=to)
    p.fill("textarea[aria-label='Message']", text)
    p.keyboard.press("Enter")

def open_settings(p):
    more_click(p, "Settings")
    p.wait_for_selector(".tr-settings", timeout=5000)

def setting(p, label, on):
    box = p.locator(".tr-settings label.check", has_text=label).locator("input")
    (box.check if on else box.uncheck)()
    time.sleep(0.2)

def caps(p):
    return p.inner_text(".captions")

def speak(p, text, final=True):
    p.evaluate("([t, f]) => window.__sr.emit(t, f)", [text, final])

procs = []
try:
    shutil.rmtree(DATA, ignore_errors=True)
    env = dict(os.environ, PORT=str(PORT), MEDIA_MODE="direct", DATA_DIR=DATA, TRANSLATE_PROVIDER="libretranslate",
               LIBRETRANSLATE_URL=f"http://127.0.0.1:{MOCK}", APP_SECRET="e2e-translate-secret-0123456789abcdef")
    procs.append(subprocess.Popen(["node", os.path.join(ROOT, "test/mock-translate-server.mjs"), str(MOCK)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    procs.append(subprocess.Popen(["node", os.path.join(ROOT, "server/index.js")], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    end = time.time() + 15
    while time.time() < end:
        try:
            get_json(BASE + "/api/health"); get_json(f"http://127.0.0.1:{MOCK}/_state"); break
        except Exception:
            time.sleep(0.2)
    # At start-up the server checks its translation key once, with the fixed word "Hello" (nothing from any meeting). Wait for it, then count only what comes after.
    end = time.time() + 10
    while time.time() < end and get_json(f"http://127.0.0.1:{MOCK}/_state")["count"] < 1:
        time.sleep(0.2)
    first = get_json(f"http://127.0.0.1:{MOCK}/_state")
    check("the server's own start-up check sends only the fixed word Hello", first["seen"] == ["Hello"], first)
    STARTUP_REQUESTS["n"] = len(first["seen"])
    cfg = get_json(BASE + "/api/config")
    check("server says translation is on and which service", cfg["translate"] == {"enabled": True, "provider": "libretranslate", "maxChars": 500}, cfg.get("translate"))

    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)
        hctx, host = user(browser, "host")
        host.goto(BASE + "/meet")
        host.fill("#lb-name", "Hostess")
        host.click("button:has-text('Start a meeting')")
        host.wait_for_url(re.compile(r"/m/TW-"))
        mid = host.url.split("/m/")[1]
        media_on(host)
        host.click("button:has-text('Start as host')")
        host.wait_for_selector(".room", timeout=15000)

        actx, asha = user(browser, "asha")
        asha.goto(f"{BASE}/m/{mid}")
        asha.fill("input[placeholder='Your name']", "Asha")
        asha.select_option("select[aria-label='I speak']", "te")
        media_on(asha)
        asha.click("button:has-text('Join now')")
        asha.wait_for_selector(".room", timeout=15000)
        for p in (host, asha):
            waitfn(p, "document.querySelectorAll('.tile.cam video').length >= 2", 20000)
        check("host (English) and Asha (Telugu) are in a live meeting", True)

        # ---- consent comes first
        check("menu offers translation", "Translate for me" in more_text(asha))
        more_click(asha, "Translate for me")
        asha.wait_for_selector(".modal", timeout=5000)
        modal = asha.inner_text(".modal")
        check("the pop-up names the service and says voice/video are not sent", "LibreTranslate" in modal and "Your voice and video are never sent" in modal and "Only text is sent" in modal, modal[:400])
        check("the pop-up is honest about the browser speech service", "speech service" in modal, modal[:500])
        check("nothing was sent to the translation service before agreeing", mock_state()["count"] == 0)
        asha.click(".modal button:has-text('Not now')")
        time.sleep(0.4)
        check("Not now keeps translation off and captions off", "Translate for me" in more_text(asha) and asha.evaluate("!window.__sr || !window.__sr.started"))
        more_click(asha, "Translate for me")
        asha.wait_for_selector(".modal", timeout=5000)
        asha.click(".modal button:has-text('Turn on')")
        waitfn(asha, "window.__sr && window.__sr.started", 5000)
        check("Turn on: translation is on and Asha's own captions start", "Translation: on" in more_text(asha))
        more_click(host, "Live captions")
        waitfn(host, "window.__sr && window.__sr.started", 5000)
        check("host turned captions on (no translation for the host)", "Translate for me" in more_text(host))

        # ---- translated captions
        speak(host, "Good morning everyone", False)
        waitfn(asha, "document.querySelector('.captions') && document.querySelector('.captions').innerText.includes('Good morning everyone')", 8000)
        check("an unfinished sentence is shown as it is (nothing sent yet)", mock_state()["count"] == 0, mock_state())
        speak(host, "Good morning everyone", True)
        waitfn(asha, "document.querySelector('.captions .cap-main') && document.querySelector('.captions .cap-main').innerText.includes('[te] Good morning everyone')", 8000)
        check("finished sentence appears translated into Telugu (mock marks it [te])", True)
        check("the original words are shown too", "Good morning everyone" in asha.inner_text(".captions .cap-orig"), caps(asha))
        check("exactly one request was made", mock_state()["count"] == 1, mock_state())
        speak(host, "Good morning everyone", True)
        time.sleep(0.8)
        check("the same sentence again is answered from the cache", mock_state()["count"] == 1, mock_state())
        check("the host does not get translations they did not ask for", "[en]" not in caps(host) and "[te]" not in caps(host), caps(host))
        speak(asha, "నమస్కారం మిత్రులారా", True)
        waitfn(host, "document.querySelector('.captions') && document.querySelector('.captions').innerText.includes('నమస్కారం మిత్రులారా')", 8000)
        check("host sees Asha's Telugu words as they are, with no request made", mock_state()["count"] == 1, mock_state())
        check("caption area is exempt from interface translation", asha.get_attribute(".captions", "data-notr") == "1")

        # ---- settings
        open_settings(asha)
        panel = asha.inner_text(".tr-settings")
        check("settings show the translation group with its privacy note", "Translate what others say" in panel and "Private messages are translated only when you tap Translate" in panel, panel[:300])
        check("translation switch is on", asha.locator(".tr-settings label.check", has_text="Translate what others say").locator("input").is_checked())
        setting(asha, "Show the original words too", False)
        speak(host, "Please open the shared file", True)
        waitfn(asha, "document.querySelector('.captions .cap-main') && document.querySelector('.captions').innerText.includes('[te] Please open the shared file')", 8000)
        check("without 'show original' only the translation is shown", asha.locator(".captions .cap-orig").count() == 0, caps(asha))
        setting(asha, "Show the original words too", True)

        # ---- read aloud
        setting(asha, "Read translations aloud", True)
        before = asha.evaluate("window.__spoken.length")
        speak(host, "See you tomorrow", True)
        waitfn(asha, "window.__spoken.length > " + str(before), 8000)
        said = asha.evaluate("window.__spoken[window.__spoken.length - 1]")
        check("the translation is read aloud in the Telugu voice setting", said["text"] == "[te] See you tomorrow" and said["lang"] == "te-IN", said)
        speak(asha, "echo of the translation", True)  # arrives while this device is still speaking
        time.sleep(0.6)
        check("the speaking device does not caption its own voice output", "echo of the translation" not in caps(host), caps(host))
        time.sleep(1.5)
        speak(asha, "a real answer from Asha", True)
        waitfn(host, "document.querySelector('.captions').innerText.includes('a real answer from Asha')", 8000)
        check("normal captions work again after the voice has finished", True)
        setting(asha, "Read translations aloud", False)

        # ---- chat
        send(host, "How are you today?")
        open_chat(asha)
        asha.wait_for_selector(".msg:has-text('How are you today?')", timeout=8000)
        btn = asha.locator(".msg:has-text('How are you today?') button:has-text('Translate')")
        check("received message has a Translate button", btn.count() == 1)
        btn.click()
        asha.wait_for_selector(".msg:has-text('How are you today?') .msg-tr", timeout=8000)
        check("tapping it shows the translation under the message", "[te] How are you today?" in asha.inner_text(".msg:has-text('How are you today?') .msg-tr"))
        before = asha.evaluate("window.__spoken.length")
        asha.click(".msg:has-text('How are you today?') button:has-text('Listen')")
        time.sleep(0.4)
        check("Listen reads the translated message aloud", asha.evaluate("window.__spoken.length") == before + 1 and asha.evaluate("window.__spoken[window.__spoken.length - 1].text") == "[te] How are you today?")
        asha.click(".msg:has-text('How are you today?') button:has-text('Hide translation')")
        check("the translation can be hidden again", asha.locator(".msg:has-text('How are you today?') .msg-tr").count() == 0)

        # automatic chat translation: public only, never private
        open_settings(asha)
        setting(asha, "Translate new chat messages automatically", True)
        send(host, PRIVATE, to="🔒 Asha (private)")
        send(host, "Auto message for everyone", to="👥 Everyone")
        open_chat(asha)
        asha.wait_for_selector(".msg:has-text('Auto message for everyone') .msg-tr", timeout=10000)
        check("new public messages are translated automatically when chosen", "[te] Auto message for everyone" in asha.inner_text(".msg:has-text('Auto message for everyone') .msg-tr"))
        asha.wait_for_selector(f".msg:has-text('{PRIVATE}')", timeout=8000)
        time.sleep(0.8)
        check("a private message is NOT translated automatically", asha.locator(f".msg:has-text('{PRIVATE}') .msg-tr").count() == 0)
        check("the private text never reached the translation service", all(PRIVATE not in t for t in mock_state()["seen"]), mock_state()["seen"])
        asha.click(f".msg:has-text('{PRIVATE}') button:has-text('Translate')")
        asha.wait_for_selector(f".msg:has-text('{PRIVATE}') .msg-tr", timeout=8000)
        check("a private message is translated only when its Translate button is tapped", any(PRIVATE in t for t in mock_state()["seen"]))

        # ---- the free limit runs out
        urllib.request.urlopen(f"http://127.0.0.1:{MOCK}/_mode?m=quota", timeout=5).read()
        n0 = mock_state()["count"]
        speak(host, "A sentence when the limit is used up", True)
        asha.wait_for_selector(".toasts >> text=free translation limit", timeout=8000)
        check("when the free limit is used up, a friendly message appears", True)
        check("the caption still shows in the speaker's language", "A sentence when the limit is used up" in caps(asha), caps(asha))
        n1 = mock_state()["count"]
        check("one request hit the limit", n1 == n0 + 1, (n0, n1))
        speak(host, "And another one", True)
        time.sleep(1.0)
        check("afterwards the app stops asking until the limit resets", mock_state()["count"] == n1, mock_state())
        urllib.request.urlopen(f"http://127.0.0.1:{MOCK}/_mode?m=ok", timeout=5).read()

        # ---- switching off
        more_click(asha, "Translation: on")
        asha.wait_for_selector(".toasts >> text=Translation is off", timeout=5000)
        check("switching off works and the menu says so", "Translate for me" in more_text(asha))
        n2 = mock_state()["count"]
        speak(host, "After switching off", True)
        waitfn(asha, "document.querySelector('.captions').innerText.includes('After switching off')", 8000)
        check("after switching off nothing is translated or sent", mock_state()["count"] == n2 and "[te] After switching off" not in caps(asha), caps(asha))

        errs = [e for e in errors if not re.search(r"favicon|net::ERR_ABORTED|Failed to load resource|status of 429", e)]
        check("no console errors", not errs, errs[:5])
        browser.close()
finally:
    for pr in procs:
        pr.terminate()
    for pr in procs:
        try: pr.wait(timeout=5)
        except Exception: pr.kill()

bad = [r for r in results if not r[1]]
print(f"\n{len(results) - len(bad)}/{len(results)} checks passed")
sys.exit(1 if bad else 0)
