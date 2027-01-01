"""The new ways to express and connect, on phone-sized screens: one-tap links, voice calls, sending to a phone,
effects, stickers, looks, themes, voice messages and files.

Self-contained: starts the TalkWorld server itself.
Usage: python3 test/e2e_express.py [port]   (set SHOTS=/some/dir to keep screenshots)"""
import sys, time, re, os, subprocess, shutil, struct, zlib, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 3517
BASE = f"http://127.0.0.1:{PORT}"
DATA = "/tmp/twdata-express"
SHOTS = os.environ.get("SHOTS", "")
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"]
def make_png(size=64):
    row = b"\x00" + bytes([124, 108, 255]) * size
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(row * size)) + chunk(b"IEND", b"")


PNG = make_png()
errors, results = [], []


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" -> " + str(detail)[:300] if detail and not ok else ""), flush=True)


def waitfn(p, js, timeout=10000):
    end = time.time() + timeout / 1000
    last = None
    while time.time() < end:
        try:
            last = p.evaluate("(() => (" + js + "))()")
            if last:
                return last
        except Exception as e:
            last = e
        time.sleep(0.15)
    raise TimeoutError("waitfn timed out: " + js[:140] + " last=" + str(last))


def seen(p, js, timeout=8000):
    try:
        return waitfn(p, js, timeout)
    except TimeoutError:
        return False


def phone(browser, label):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                              timezone_id="Asia/Kolkata", permissions=["camera", "microphone"])
    p = ctx.new_page()
    p.on("console", lambda m: errors.append(f"[{label}] {m.text}") if m.type == "error" else None)
    p.on("pageerror", lambda e: errors.append(f"[{label}] pageerror {e}"))
    return p


def shot(p, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        time.sleep(0.5)
        p.screenshot(path=os.path.join(SHOTS, name + ".png"))


def enter(p, name, host=False):
    p.wait_for_selector(".preview")
    p.fill("input[placeholder='Your name']", name)
    p.click("button:has-text('Start as host')" if host else "button:has-text('Join now')")
    p.wait_for_selector(".room", timeout=15000)


def more(p, label):
    p.click("#cb-more")
    p.click(f".menu button:has-text('{label}')")


def no_sideways(p):
    return p.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


shutil.rmtree(DATA, ignore_errors=True)
env = dict(os.environ, PORT=str(PORT), HOST="127.0.0.1", MEDIA_MODE="direct", DATA_DIR=DATA,
           TRANSLATE_PROVIDER="none", RATE_CREATE_PER_MIN="1000", ASSIST="off")
server = subprocess.Popen(["node", "server/index.js"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
try:
    for _ in range(80):
        try:
            urllib.request.urlopen(BASE + "/api/config", timeout=1)
            break
        except Exception:
            time.sleep(0.2)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)

        # ---------- lobby, theme, instant link ----------
        host = phone(browser, "host")
        host.goto(BASE + "/meet")
        host.wait_for_selector(".quick .qa")
        check("lobby shows four quick actions", host.locator(".quick .qa").count() == 4)
        check("lobby fits the phone width", no_sideways(host))
        shot(host, "01-lobby")
        host.click(".swatch[aria-label='Sunset']")
        check("theme changes", host.evaluate("document.documentElement.dataset.theme") == "sunset")
        shot(host, "02-lobby-sunset")
        host.reload()
        host.wait_for_selector(".quick .qa")
        check("theme is remembered", host.evaluate("document.documentElement.dataset.theme") == "sunset")
        host.click(".swatch[aria-label='Aurora']")
        host.click(".qa:has-text('Instant link')")
        host.wait_for_selector(".share-sheet")
        link = host.input_value(".share-sheet input[aria-label='Meeting link']")
        check("one tap makes a meeting link", re.search(r"/m/TW-[A-Z0-9]{6}$", link), link)
        host.click("summary:has-text('Send to a phone number')")
        host.fill("input[aria-label='Phone number']", "98765 43210")
        check("phone number gets the India code", host.locator("text=✓ +919876543210").count() == 1)
        wa = host.evaluate("TW.share.waUrl(TW.share.phoneNumber('+91 98765-43210'), 'hi there')")
        check("WhatsApp link is built for that number", wa == "https://wa.me/919876543210?text=hi%20there", wa)
        shot(host, "03-share-link")
        host.click(".modal .acts button:has-text('Join now')")
        enter(host, "Ravi", host=True)
        check("instant link opens the meeting as host", seen(host, "document.querySelectorAll('.tile.cam').length === 1 && document.body.textContent.includes('👑')"))

        guest = phone(browser, "guest")
        guest.goto(link)
        enter(guest, "Asha")
        check("guest joins by the link", seen(host, "document.querySelectorAll('.tile.cam').length === 2", 15000))
        seen(guest, "document.querySelectorAll('.tile.cam').length === 2", 15000)

        # ---------- effects and stickers ----------
        host.click("#cb-react")
        host.click(".react-bar button[aria-label='Effects and stickers']")
        host.wait_for_selector(".fx-grid")
        check("ten effects and ten stickers", host.locator(".fx-btn").count() == 20)
        shot(host, "04-effects")
        host.click(".fx-btn:has-text('Confetti')")
        check("sender sees confetti", seen(host, "!!document.querySelector('canvas.fx-canvas')"))
        check("the other person sees confetti", seen(guest, "!!document.querySelector('canvas.fx-canvas')"))
        shot(guest, "05-confetti")
        check("effect clears itself", seen(guest, "!document.querySelector('canvas.fx-canvas')", 9000))
        time.sleep(0.5)
        more(host, "Effects and stickers")
        host.click(".fx-btn:has-text('Hello')")
        check("sticker reaches the other person", seen(guest, "(document.querySelector('.sticker b')||{}).textContent === 'Hello'"))
        shot(guest, "06-sticker")

        # ---------- my look ----------
        more(host, "My look")
        host.click(".pick:has-text('Warm')")
        host.click(".pick:has-text('Hearts')")
        shot(host, "07-mylook")
        host.click(".modal .acts button:has-text('Done')")
        check("my colours show on my tile", seen(host, "!!document.querySelector('.tile.cam.look-warm .vframe.f-hearts')"))
        check("and on the other phone", seen(guest, "!!document.querySelector('.tile.cam.look-warm .vframe.f-hearts')"))
        shot(guest, "08-frame")

        # ---------- voice message ----------
        host.click("#cb-chat")
        host.click("button[aria-label='Record a voice message']")
        host.wait_for_selector(".recbar")
        host.select_option(".recbar select", "robot")
        time.sleep(2.2)
        shot(host, "09-recording")
        host.click("button[aria-label='Send voice message']")
        check("sender sees the voice message", seen(host, "!!document.querySelector('.msg.me .voice-msg')"))
        guest.click("#cb-chat")
        check("the other person receives it", seen(guest, "!!document.querySelector('.msg .voice-msg')"))
        guest.click(".voice-play")
        check("it plays", seen(guest, "document.querySelector('.voice-play').textContent === '⏸'", 5000))
        shot(guest, "10-voice-message")
        check("and finishes", seen(guest, "document.querySelector('.voice-play').textContent === '▶'", 12000))

        # ---------- picture and file ----------
        host.set_input_files("input[aria-label='Choose a file']", files=[{"name": "photo.png", "mimeType": "image/png", "buffer": PNG}])
        check("picture arrives", seen(guest, "[...document.querySelectorAll('.file-name')].some(e => e.textContent.includes('photo.png'))"))
        guest.click("button:has-text('View picture')")
        check("picture opens", seen(guest, "(document.querySelector('.file-msg img')||{}).naturalWidth === 64"))
        host.set_input_files("input[aria-label='Choose a file']", files=[{"name": "notes.txt", "mimeType": "text/plain", "buffer": b"hello notes"}])
        check("other files arrive", seen(guest, "[...document.querySelectorAll('.file-name')].some(e => e.textContent.includes('notes.txt'))"))
        with guest.expect_download() as dl:
            guest.locator(".file-msg:has-text('notes.txt') button:has-text('Save')").click()
        got = open(dl.value.path(), "rb").read()
        check("saved file has the same content", got == b"hello notes", got)
        shot(guest, "11-files")
        check("meeting screen fits the phone width", no_sideways(guest) and no_sideways(host))

        # ---------- invite panel ----------
        host.click("button[aria-label='Invite people']")
        check("invite panel can send to a phone number", seen(host, "[...document.querySelectorAll('summary')].some(s => s.textContent.includes('Send to a phone number'))"))

        # ---------- voice call ----------
        caller = phone(browser, "caller")
        caller.goto(BASE + "/meet")
        caller.click(".qa:has-text('Voice call')")
        caller.wait_for_selector(".share-sheet")
        vlink = caller.input_value(".share-sheet input[aria-label='Meeting link']")
        check("voice call link ends in ?v=1", vlink.endswith("?v=1"), vlink)
        shot(caller, "12-call-link")
        caller.click(".modal .acts button:has-text('Start the call')")
        caller.wait_for_selector(".preview")
        check("pre-join says voice call", caller.locator(".chip:has-text('Voice call')").count() == 1)
        enter(caller, "Kiran", host=True)
        check("camera stays off in a voice call", seen(caller, "!!document.querySelector('.tile.cam.cam-off')"))
        callee = phone(browser, "callee")
        callee.goto(vlink)
        enter(callee, "Meena")
        check("the other person joins the call with camera off", seen(caller, "document.querySelectorAll('.tile.cam.cam-off').length === 2", 15000))
        shot(callee, "13-voice-call")

        # ---------- shortcuts and Telugu ----------
        s = phone(browser, "shortcut")
        s.goto(BASE + "/meet?instant=1")
        s.wait_for_selector(".share-sheet")
        check("app shortcut makes a link at once", s.url.endswith("/meet"), s.url)
        s.click(".modal .acts button:has-text('Close')")
        s.select_option(".langpick", "te")
        check("lobby turns Telugu", seen(s, "document.querySelector('.qa b').textContent === 'తక్షణ లింక్'"))
        check("greetings stay in their own scripts", s.evaluate("document.querySelector('.hellos span').textContent") == "Hello")
        shot(s, "14-lobby-telugu")
        s.click(".qa >> nth=0")
        s.wait_for_selector(".share-sheet")
        check("share sheet is Telugu", seen(s, "document.querySelector('.modal h3').textContent.includes('మీ లింక్ సిద్ధంగా ఉంది')"))
        shot(s, "15-share-telugu")
        browser.close()
finally:
    server.terminate()
    server.wait(timeout=10)

bad = [e for e in errors if "favicon" not in e]
check("no page errors", not bad, bad[:5])
print(f"\n{sum(ok for _, ok, _ in results)}/{len(results)} checks passed")
sys.exit(0 if all(ok for _, ok, _ in results) else 1)
