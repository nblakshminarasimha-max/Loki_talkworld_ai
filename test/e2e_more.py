"""More end-to-end checks: password, waiting room, lock, screen share, mobile layout, bad links, many people."""
import sys, time, json, re
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3111"
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required",
        "--auto-select-desktop-capture-source=Entire screen", "--auto-accept-this-tab-capture"]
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

def user(browser, label, w=1100, h=760, mobile=False):
    kw = dict(viewport={"width": w, "height": h}, permissions=["camera", "microphone"])
    if mobile:
        kw.update(is_mobile=True, has_touch=True, device_scale_factor=2)
    ctx = browser.new_context(**kw)
    p = ctx.new_page()
    p.on("console", lambda m: errors.append(f"[{label}] {m.text}") if m.type == "error" and not re.search(r"Failed to load resource: the server responded with a status of (401|403|404|423)", m.text) else None)
    p.on("pageerror", lambda e: errors.append(f"[{label}] pageerror {e}"))
    return ctx, p

def media_on(p):
    p.click("text=Turn on camera & mic")
    waitfn(p, "document.querySelector('.preview video') && document.querySelector('.preview video').videoWidth > 0", 10000)

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)

    # ---- host creates a meeting with password + waiting room
    hctx, host = user(browser, "host")
    host.goto(BASE + "/meet")
    host.fill("#lb-name", "Hostess")
    host.click("summary:has-text('Options')")
    host.fill("input[placeholder='Password (optional)']", "sesame")
    host.fill("input[placeholder='Meeting name (optional)']", "Weekly sync")
    host.check(".check input[type=checkbox]")
    host.click("button:has-text('Start a meeting')")
    host.wait_for_url(re.compile(r"/m/TW-"))
    mid = host.url.split("/m/")[1]
    media_on(host)
    host.click("button:has-text('Start as host')")
    host.wait_for_selector(".room", timeout=15000)
    check("host joins own password meeting without password", True)
    check("title shown with lock", "Weekly sync" in host.inner_text(".topbar"))

    # ---- wrong / missing password
    gctx, g = user(browser, "guest1")
    g.goto(f"{BASE}/m/{mid}")
    g.fill("input[placeholder='Your name']", "Guest One")
    g.click("button:has-text('Join now')")
    g.wait_for_selector(".err:has-text('password')")
    check("missing password is refused", True)
    g.fill("input[placeholder='Meeting password']", "nope")
    g.click("button:has-text('Join now')")
    g.wait_for_selector(".err:has-text('not correct')")
    check("wrong password is refused", True)
    g.fill("input[placeholder='Meeting password']", "sesame")
    media_on(g)
    g.click("button:has-text('Join now')")
    g.wait_for_selector("text=Waiting for the host")
    check("correct password goes to waiting room", True)
    host.wait_for_selector(".toast:has-text('wants to join')", timeout=8000)
    check("host is told someone is waiting", True)
    host.click("#cb-people")
    host.click("button:has-text('Admit')")
    g.wait_for_selector(".room", timeout=15000)
    check("admitted guest enters room", True)
    waitfn(host, "document.querySelectorAll('.tile.cam').length === 2", 10000)
    waitfn(g, "[...document.querySelectorAll('.tile.cam:not(.cam-off) video')].filter(v => v.videoWidth > 0).length >= 2", 20000)
    check("video flows after admit", True)

    # ---- denied guest
    g2ctx, g2 = user(browser, "guest2")
    g2.goto(f"{BASE}/m/{mid}")
    g2.fill("input[placeholder='Your name']", "Guest Two")
    g2.fill("input[placeholder='Meeting password']", "sesame")
    g2.click("button:has-text('Join now')")
    g2.wait_for_selector("text=Waiting for the host")
    host.wait_for_selector("button:has-text('❌')", timeout=8000)
    host.click("button:has-text('❌')")
    g2.wait_for_selector("text=did not let you in", timeout=10000)
    check("denied guest is told so", True)

    # ---- lock
    host.check(".panel label:has-text('Lock meeting') input")
    time.sleep(0.5)
    g3ctx, g3 = user(browser, "guest3")
    g3.goto(f"{BASE}/m/{mid}")
    g3.fill("input[placeholder='Your name']", "Guest Three")
    g3.fill("input[placeholder='Meeting password']", "sesame")
    g3.click("button:has-text('Join now')")
    g3.wait_for_selector(".err:has-text('locked')")
    check("locked meeting refuses new people", True)
    host.uncheck(".panel label:has-text('Lock meeting') input")

    # ---- screen share (host shares, guest sees a screen tile)
    host.keyboard.press("Escape")
    host.click("#cb-share")
    try:
        g.wait_for_selector(".tile.screen", timeout=10000)
        waitfn(g, "[...document.querySelectorAll('.tile.screen video')].some(v => v.videoWidth > 0)", 15000)
        check("guest sees the shared screen", True)
        check("layout switched to spotlight", g.locator(".stage.spot").count() == 1)
        host.click("#cb-share")
        waitfn(g, "document.querySelectorAll('.tile.screen').length === 0", 8000)
        check("screen share stops cleanly", True)
    except Exception as e:
        check("screen share works in headless (needs a capture source)", False, str(e)[:200])

    # ---- invite panel (link, QR, calendar)
    host.click("#cb-more")
    host.click("button:has-text('Invite people')")
    host.wait_for_selector(".qr img")
    check("invite panel shows QR code", host.locator(".qr img").count() == 1)
    val = host.input_value(".panel input[aria-label='Meeting link']")
    check("invite link is correct", val.endswith("/m/" + mid), val)
    with host.expect_download() as dl:
        host.click("button:has-text('Add to calendar')")
    check("calendar file downloads", dl.value.suggested_filename.endswith(".ics"), dl.value.suggested_filename)

    # ---- settings + data saver
    host.click("#cb-more")
    host.click("button:has-text('Settings')")
    host.select_option("select[aria-label='Data usage']", "saver")
    time.sleep(0.8)
    check("data saver keeps camera running", host.locator("#cb-cam.off").count() == 0)
    host.select_option("select[aria-label='Data usage']", "audio")
    waitfn(host, "document.querySelector('#cb-cam').classList.contains('dim')", 5000)
    check("audio-only turns the camera off", host.evaluate("TW.app.state.media.tracks.cam === null") and host.locator(".tile.cam-off").count() >= 1)
    waitfn(g, "document.querySelector('.tile:has(.badges) .badges') && [...document.querySelectorAll('.badges')].some(b => b.textContent.includes('📴'))", 8000)
    check("others see the audio-only badge", True)
    host.select_option("select[aria-label='Data usage']", "auto")
    host.keyboard.press("Escape")

    # ---- bad links
    bctx, b = user(browser, "bad")
    b.goto(BASE + "/m/TW-ZZZZZZ")
    b.wait_for_selector("text=Meeting not found")
    check("unknown meeting shows a friendly page", True)
    b.goto(BASE + "/api/nothing")
    check("unknown api route gives json 404", "not_found" in b.inner_text("body"))
    b.goto(BASE + "/meet")
    b.fill("input[aria-label='Meeting link or code']", "garbage!!")
    b.click("button:has-text('Continue')")
    check("bad join code is rejected", b.locator(".err:has-text('does not look like')").count() == 1)
    b.fill("input[aria-label='Meeting link or code']", f"{BASE}/m/{mid}")
    b.click("button:has-text('Continue')")
    b.wait_for_selector("h2:has-text('Weekly sync')")
    check("pasting a full link opens the meeting", True)

    # ---- mobile layout
    mctx, m = user(browser, "mobile", 390, 780, mobile=True)
    m.goto(f"{BASE}/m/{mid}")
    m.fill("input[placeholder='Your name']", "Phone User")
    m.fill("input[placeholder='Meeting password']", "sesame")
    media_on(m)
    m.screenshot(path="/tmp/mobile_prejoin.png")
    m.click("button:has-text('Join now')")
    m.wait_for_selector("text=Waiting for the host")
    host.click("button:has-text('Admit')") if host.locator("button:has-text('Admit')").count() else None
    host.click("#cb-people") if host.locator(".panel").count() == 0 else None
    host.wait_for_selector("button:has-text('Admit')", timeout=8000)
    host.click("button:has-text('Admit')")
    m.wait_for_selector(".room", timeout=15000)
    waitfn(m, "document.querySelectorAll('.tile.cam').length === 3", 15000)
    time.sleep(1.5)
    m.screenshot(path="/tmp/mobile_room.png")
    overflow = m.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")
    check("mobile: no horizontal overflow", not overflow)
    vis = m.evaluate("""() => [...document.querySelectorAll('.cbtn')].filter(b => b.offsetParent !== null).map(b => { const r = b.getBoundingClientRect(); return [b.id, Math.round(r.left), Math.round(r.right)]; })""")
    check("mobile: control buttons are shown", len(vis) >= 6, vis)
    m.click("#cb-chat")
    m.wait_for_selector(".panel")
    pr = m.evaluate("(() => { const r = document.querySelector('.panel').getBoundingClientRect(); return [r.left, r.right, r.bottom, innerHeight]; })()")
    check("mobile: chat sheet fits the screen", pr[0] >= 0 and pr[1] <= 391 and pr[2] <= pr[3] + 1, pr)
    m.screenshot(path="/tmp/mobile_chat.png")
    m.click("button[aria-label='Close panel']")
    m.click("#cb-more")
    m.wait_for_selector(".menu")
    m.screenshot(path="/tmp/mobile_more.png")
    m.keyboard.press("Escape")

    # ---- phone leaves; host ends
    host.keyboard.press("Escape")
    host.click("#cb-leave")
    host.click(".modal button:has-text('End meeting for everyone')")
    m.wait_for_selector("text=Meeting ended", timeout=8000)
    g.wait_for_selector("text=Meeting ended", timeout=8000)
    check("ended meeting refuses new joiners", True)
    late_ctx, late = user(browser, "late")
    late.goto(f"{BASE}/m/{mid}")
    late.wait_for_selector("text=This meeting has ended")
    check("late joiner sees 'meeting ended'", True)
    browser.close()

print("\nconsole/page errors:", len(errors))
for e in errors: print("  ", e)
failed = [r for r in results if not r[1]]
print(f"{len(results)-len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed or errors else 0)
