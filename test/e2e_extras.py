"""Extras: save chat, record meeting (video + mixed audio saved on the device), recording notice to everyone."""
import sys, time, re, os, subprocess, json, tempfile
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3111"
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"]
errors, results = [], []

def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" -> " + str(detail) if detail and not ok else ""))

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

def user(browser, label):
    ctx = browser.new_context(viewport={"width": 1100, "height": 760}, permissions=["camera", "microphone"], accept_downloads=True)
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

def more(p, label):
    p.click("#cb-more")
    p.click(f".menu >> text={label}")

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

    gctx, g = user(browser, "guest")
    g.goto(f"{BASE}/m/{mid}")
    g.fill("input[placeholder='Your name']", "Guest")
    media_on(g)
    g.click("button:has-text('Join now')")
    g.wait_for_selector(".room", timeout=15000)
    waitfn(host, "document.querySelectorAll('.tile.cam video').length >= 2", 15000)
    waitfn(g, "document.querySelectorAll('.tile.cam video').length >= 2", 15000)
    check("two people are in a live meeting", True)

    # ---- chat + save chat
    host.click("#cb-chat")
    host.fill("textarea[aria-label='Message']", "hello from the host 😀")
    host.keyboard.press("Enter")
    g.click("#cb-chat")
    g.wait_for_selector(".msg:has-text('hello from the host')", timeout=8000)
    g.fill("textarea[aria-label='Message']", "namaste from guest")
    g.keyboard.press("Enter")
    host.wait_for_selector(".msg:has-text('namaste from guest')", timeout=8000)
    host.keyboard.press("Escape")
    with host.expect_download(timeout=8000) as dl:
        more(host, "Save chat to a file")
    path = dl.value.path()
    txt = open(path, encoding="utf-8").read()
    check("saved chat has both messages", "hello from the host" in txt and "namaste from guest" in txt, txt[:300])
    check("saved chat has names and meeting code", "Guest:" in txt and "You:" in txt and mid in txt)
    check("saved file name is sensible", dl.value.suggested_filename.startswith("TalkWorld-chat-") and dl.value.suggested_filename.endswith(".txt"), dl.value.suggested_filename)

    # ---- recording
    more(host, "Record meeting")
    host.wait_for_selector(".pill.rec:visible", timeout=5000)
    check("recording indicator is shown", True)
    waitfn(g, "document.body.innerText.includes('started recording this meeting')", 8000)
    check("everyone is told that a recording started", True)
    time.sleep(5)
    host.keyboard.press("Escape")
    with host.expect_download(timeout=20000) as dl2:
        more(host, "Stop recording")
    rpath = dl2.value.path()
    size = os.path.getsize(rpath)
    check("recording file saved with content", size > 20000, size)
    check("recording is webm", dl2.value.suggested_filename.endswith(".webm"), dl2.value.suggested_filename)
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height", "-of", "json", rpath], capture_output=True, text=True)
    info = json.loads(out.stdout or "{}") if out.returncode == 0 else {}
    kinds = sorted(s.get("codec_type") for s in info.get("streams", []))
    check("recording has video AND audio streams", kinds == ["audio", "video"], (kinds, out.stderr[:200]))
    vs = [s for s in info.get("streams", []) if s.get("codec_type") == "video"]
    check("recording video is 1280x720", vs and vs[0].get("width") == 1280 and vs[0].get("height") == 720, vs)
    # is the picture actually showing people (not a black screen)? mean brightness of a frame
    frame = tempfile.mktemp(suffix=".png")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "2", "-i", rpath, "-frames:v", "1", frame], capture_output=True)
    bright = None
    try:
        from PIL import Image, ImageStat
        im = Image.open(frame).convert("RGB").resize((160, 90))
        px = list(im.getdata())
        # share of pixels that are clearly not the dark app background
        bright = round(100 * sum(1 for r, g_, b in px if (r + g_ + b) / 3 > 40) / len(px))
    except Exception as e:
        bright = None
    check("recorded picture is not blank", bright is not None and bright > 20, "percent of lit pixels: %s" % bright)
    # audio is not silent (the fake mic beeps)
    vol = subprocess.run(["ffmpeg", "-v", "info", "-i", rpath, "-af", "volumedetect", "-vn", "-f", "null", "-"], capture_output=True, text=True)
    m = re.search(r"mean_volume: (-?[0-9.]+) dB", vol.stderr)
    check("recorded audio is not silent", m and float(m.group(1)) > -60, m.group(1) if m else vol.stderr[-200:])
    check("recording indicator disappears after stop", host.locator(".pill.rec:visible").count() == 0)

    # ---- leaving while recording saves the file instead of losing it
    more(host, "Record meeting")
    host.wait_for_selector(".pill.rec:visible", timeout=5000)
    time.sleep(3)
    with host.expect_download(timeout=20000) as dl3:
        host.click("#cb-leave")
        host.click(".modal button:has-text('Leave')")
    check("leaving during a recording still saves it", os.path.getsize(dl3.value.path()) > 5000)
    browser.close()

print("\nconsole/page errors:", len(errors))
for e in errors: print("  ", e)
failed = [r for r in results if not r[1]]
print(f"{len(results)-len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed or errors else 0)
