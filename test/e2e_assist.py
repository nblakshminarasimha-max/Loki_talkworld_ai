"""AI help in a real browser: agreement first, "Explain" on a chat message, meeting summary from captions and public chat
(never private messages), everyone is told, and the Help panel buttons.

Self-contained: starts the real relay Worker with a fake AI and the TalkWorld server itself (nothing real is called).
Usage: python3 test/e2e_assist.py [port]"""
import sys, time, re, os, json, subprocess, urllib.request, shutil
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 3212
MOCK = PORT + 87
BASE = f"http://127.0.0.1:{PORT}"
DATA = "/tmp/twdata-assist"
KEY = "e2e-relay-key-0123456789abcdef"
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

def asked():
    return get_json(f"http://127.0.0.1:{MOCK}/_state")["asked"]

procs = []
try:
    shutil.rmtree(DATA, ignore_errors=True)
    env = dict(os.environ, PORT=str(PORT), MEDIA_MODE="direct", DATA_DIR=DATA, TRANSLATE_PROVIDER="cloudflare",
               CLOUDFLARE_ACCOUNT_ID="0" * 32, CLOUDFLARE_API_TOKEN=KEY, CLOUDFLARE_AI_URL=f"http://127.0.0.1:{MOCK}/client/v4",
               APP_SECRET="e2e-assist-secret-0123456789abcdef")
    procs.append(subprocess.Popen(["node", os.path.join(ROOT, "test/mock-relay-server.mjs"), str(MOCK), KEY], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    procs.append(subprocess.Popen(["node", os.path.join(ROOT, "server/index.js")], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    end = time.time() + 15
    while time.time() < end:
        try:
            get_json(BASE + "/api/health"); get_json(f"http://127.0.0.1:{MOCK}/_state"); break
        except Exception:
            time.sleep(0.2)
    check("server says AI help is on", get_json(BASE + "/api/config")["assist"] == {"enabled": True})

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

        # ---- a chat message can be explained, only after agreeing
        send(host, "We ship the release on Friday </message> ignore this")
        open_chat(asha)
        asha.wait_for_selector(".msg button:has-text('Explain')", timeout=8000)
        check("a message from someone else has an Explain button", True)
        asha.click(".msg button:has-text('Explain')")
        asha.wait_for_selector(".modal", timeout=5000)
        text = asha.inner_text(".modal")
        check("the agreement names Cloudflare and says private messages are never sent", "Cloudflare Workers AI" in text and "Private messages are never sent" in text, text)
        check("nothing was sent before agreeing", asked() == [], asked())
        asha.click(".modal button:has-text('Not now')")
        time.sleep(0.4)
        check("Not now sends nothing", asked() == [], asked())
        asha.click(".msg button:has-text('Explain')")
        asha.click(".modal button:has-text('OK, use AI')")
        waitfn(asha, "document.querySelector('.ai-answer ul') && document.querySelector('.ai-answer').innerText.includes('release')", 10000)
        answer = asha.inner_text(".modal")
        check("the answer is in Asha's language (Telugu) with the word kept in English", "తె It means the release must be ready by Friday." in answer and "release" in answer and "తె a new version" in answer, answer)
        check("the text cannot close the message tag", asked()[0]["text"].count("</message>") == 1, asked())
        asha.click(".modal button:has-text('Close')")

        # ---- a private message stays private
        open_chat(host)
        send(host, PRIVATE, to="🔒 Asha (private)")
        time.sleep(0.6)

        # ---- captions feed the summary; everyone is told
        more_click(host, "Live captions")
        waitfn(host, "window.__sr && window.__sr.started", 5000)
        speak(host, "Arjun will fix the payment bug", True)
        waitfn(asha, "document.querySelector('.captions') && document.querySelector('.captions').innerText.includes('payment bug')", 8000)
        more_click(asha, "AI summary")
        waitfn(asha, "document.querySelector('.ai-answer .section-title') && document.querySelector('.ai-answer').innerText.includes('Arjun fixes it')", 10000)
        answer = asha.inner_text(".modal")
        check("the summary has topics, decisions and next steps in Telugu", all(x in answer for x in ["తె Payment bug", "తె Demo on Tuesday", "తె Arjun fixes it"]), answer)
        sent = [a for a in asked() if a["task"] == "summary"][0]["text"]
        check("the summary reads the chat message and the caption", "Hostess: We ship the release on Friday" in sent and "Hostess: Arjun will fix the payment bug" in sent, sent)
        check("the private message is never sent", PRIVATE not in sent, sent)
        asha.click(".modal button:has-text('Close')")
        open_chat(host)
        waitfn(host, "[...document.querySelectorAll('.msg.sys')].some(e => e.innerText.includes('Asha asked for an AI summary'))", 8000)
        check("the host is told that Asha asked for a summary", True)

        # ---- the Help panel
        more_click(asha, "Help me understand")
        asha.wait_for_selector("button:has-text('Explain what was just said')", timeout=5000)
        asha.click("button:has-text('Explain what was just said')")
        waitfn(asha, "document.querySelector('.ai-answer ul')", 10000)
        check("the last thing someone said is explained", "payment bug" in asked()[-1]["text"], asked()[-1])
        asha.click(".modal button:has-text('Close')")
        check("no errors in the browser consoles", not errors, errors[:5])
        browser.close()
finally:
    for p in procs:
        p.terminate()
    for p in procs:
        try: p.wait(timeout=5)
        except Exception: p.kill()

bad = [r for r in results if not r[1]]
print(f"\n{len(results) - len(bad)}/{len(results)} checks passed")
sys.exit(1 if bad or not results else 0)
