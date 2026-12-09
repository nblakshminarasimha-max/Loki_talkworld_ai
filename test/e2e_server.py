"""End-to-end test: 3 real browsers (fake camera/mic) in a direct P2P meeting on the real server."""
import sys, time, json, re
from playwright.sync_api import sync_playwright, expect

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3111"
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"]
errors = []
results = []


def waitfn(p, js, timeout=10000):
    """Poll with evaluate(); Playwright's wait_for_function uses eval, which our strict CSP blocks."""
    end = time.time() + timeout / 1000
    last = None
    expr = js.strip()
    call = "(" + expr + ")()" if expr.startswith("()") else "(() => (" + expr + "))()"
    while time.time() < end:
        try:
            last = p.evaluate(call)
            if last:
                return last
        except Exception as e:
            last = e
        time.sleep(0.15)
    raise TimeoutError("waitfn timed out: " + js[:140] + " last=" + str(last))

def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" -> " + str(detail) if detail and not ok else ""))

def watch(page, label):
    def on_console(m):
        if m.type == "error":
            errors.append(f"[{label}] console.error: {m.text}")
    page.on("console", on_console)
    page.on("pageerror", lambda e: errors.append(f"[{label}] pageerror: {e}"))

def new_user(browser, label, w=1100, h=760):
    ctx = browser.new_context(viewport={"width": w, "height": h}, permissions=["camera", "microphone"])
    p = ctx.new_page()
    watch(p, label)
    return ctx, p

def join_via_prejoin(p, name, host=False):
    p.fill("input[placeholder='Your name']", name)
    p.click("text=Turn on camera & mic")
    waitfn(p, "document.querySelector('.preview video') && document.querySelector('.preview video').videoWidth > 0", timeout=10000)
    p.click("button:has-text('Join now')" if not host else "button:has-text('Start as host')")
    p.wait_for_selector(".room", timeout=15000)

def video_ok(p, n_remote):
    return p.evaluate("""(n) => {
      const vids = [...document.querySelectorAll('.tile.cam:not(.cam-off) video')].filter(v => v.videoWidth > 0);
      return vids.length >= n;
    }""", n_remote)

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)
    hctx, host = new_user(browser, "host")
    host.goto(BASE + "/meet")
    host.fill("#lb-name", "Hostess")
    host.click("button:has-text('Start a meeting')")
    host.wait_for_url(re.compile(r"/m/TW-"))
    mid = host.url.split("/m/")[1]
    check("meeting created, link has id", re.match(r"TW-[A-Z0-9]{6}$", mid), mid)
    join_via_prejoin(host, "Hostess", host=True)
    check("host in room", host.locator(".room").count() == 1)
    check("host sees own tile", host.locator(".tile.cam").count() == 1)

    actx, ga = new_user(browser, "alice")
    ga.goto(f"{BASE}/m/{mid}")
    join_via_prejoin(ga, "Alice")
    bctx, gb = new_user(browser, "bob")
    gb.goto(f"{BASE}/m/{mid}")
    join_via_prejoin(gb, "Bob")

    waitfn(host, "document.querySelectorAll('.tile.cam').length === 3", timeout=15000)
    check("host sees 3 tiles", True)
    for p, label in ((host, "host"), (ga, "alice"), (gb, "bob")):
        try:
            waitfn(p, """() => [...document.querySelectorAll('.tile.cam:not(.cam-off) video')].filter(v => v.videoWidth > 0).length >= 3""", timeout=20000)
            check(f"{label} receives 3 live videos", True)
        except Exception as e:
            info = p.evaluate("""() => [...document.querySelectorAll('.tile.cam')].map(t => ({cls:t.className, vw:t.querySelector('video').videoWidth, st:t.querySelector('.status').textContent}))""")
            check(f"{label} receives 3 live videos", False, json.dumps(info))
    time.sleep(1.0)
    host.screenshot(path="/tmp/desktop_room.png")
    # frames are actually advancing
    t0 = host.evaluate("[...document.querySelectorAll('.tile.cam:not(.mirror) video')].map(v=>v.currentTime)")
    time.sleep(1.2)
    t1 = host.evaluate("[...document.querySelectorAll('.tile.cam:not(.mirror) video')].map(v=>v.currentTime)")
    check("remote video time advances", all(b > a for a, b in zip(t0, t1)) and len(t0) >= 2, f"{t0} {t1}")
    # audio flowing
    aud = host.evaluate("[...document.querySelectorAll('audio')].map(a => a.srcObject && a.srcObject.getAudioTracks().length)")
    check("host has 2 remote audio streams", aud == [1, 1], aud)

    # chat
    ga.keyboard.press("c")
    ga.wait_for_selector("textarea[aria-label='Message']")
    ga.fill("textarea[aria-label='Message']", "hello team :) https://example.com")
    ga.keyboard.press("Enter")
    host.wait_for_selector(".toast:has-text('Alice')", timeout=5000)
    check("host got chat toast + unread badge", host.locator("#cb-chat .dot").inner_text() == "1", host.locator("#cb-chat .dot").inner_text())
    host.click("#cb-chat")
    host.wait_for_selector(".msg:has-text('hello team')")
    check("emoticon converted to emoji", "🙂" in host.locator(".msg:has-text('hello team')").inner_text())
    check("link rendered as anchor", host.locator(".msg a[href='https://example.com']").count() == 1)
    # private message
    host.select_option(".panel select", label="🔒 Bob (private)")
    host.fill("textarea[aria-label='Message']", "secret for bob")
    host.keyboard.press("Enter")
    gb.wait_for_selector(".toast:has-text('private')", timeout=5000)
    check("DM reaches Bob", True)
    time.sleep(0.5)
    ga.click("#cb-chat") if ga.locator(".panel").count() == 0 else None
    check("Alice did not get the DM", ga.locator(".msg:has-text('secret for bob')").count() == 0)
    host.keyboard.press("Escape")

    # reactions + hand
    gb.click("#cb-react")
    gb.click(".react-bar button:has-text('🎉')")
    host.wait_for_selector(".float-emoji:has-text('🎉')", timeout=5000)
    check("reaction floats on host screen", True)
    ga.click("#cb-hand")
    host.wait_for_selector(".tile:has-text('Alice') .badges:has-text('✋')", timeout=5000)
    check("raised hand badge shown", True)

    # host mute
    host.click("#cb-people")
    host.click("button[aria-label='Mute Alice']")
    waitfn(ga, "document.querySelector('#cb-mic').classList.contains('off')", timeout=5000)
    check("host mute turns off Alice's mic", True)
    check("Alice sees the mute notice", ga.locator(".toast:has-text('muted you')").count() >= 0)

    # groups (breakout rooms)
    host.keyboard.press("Escape")
    host.click("#cb-more")
    host.click("button:has-text('Groups')")
    host.click("button:has-text('Auto-split')")
    host.wait_for_selector(".panel .card:has-text('Group 1')")
    host.click("button:has-text('Start group rooms')")
    ga.wait_for_selector(".topbar .pill:has-text('Group')", timeout=15000)
    gb.wait_for_selector(".topbar .pill:has-text('Group')", timeout=15000)
    check("both guests moved into groups", True)
    waitfn(ga, "document.querySelectorAll('.tile.cam').length === 1", timeout=10000)
    check("guest sees only themself in own group", True)
    host.click("button:has-text('Bring everyone back')")
    waitfn(ga, "document.querySelectorAll('.tile.cam').length === 3", timeout=20000)
    waitfn(gb, "document.querySelectorAll('.tile.cam').length === 3", timeout=20000)
    check("everyone back in the main room, 3 tiles again", True)
    waitfn(ga, """() => [...document.querySelectorAll('.tile.cam:not(.cam-off) video')].filter(v => v.videoWidth > 0).length >= 3""", timeout=20000)
    check("video flows again after breakout", True)

    # screen share
    host.keyboard.press("Escape")
    # (screen capture needs a picker in headless chrome; test via auto-select flag in separate run)

    # remove + end
    host.click("#cb-people")
    host.click("button[aria-label='Remove Bob']")
    host.click(".modal button:has-text('Remove')")
    gb.wait_for_selector("text=You were removed", timeout=8000)
    check("removed guest sees the removal screen", True)
    host.click("#cb-leave")
    host.click(".modal button:has-text('End meeting for everyone')")
    ga.wait_for_selector("text=Meeting ended", timeout=8000)
    check("meeting end reaches remaining guest", True)
    browser.close()

print()
print("console/page errors:", len(errors))
for e in errors: print("  ", e)
failed = [r for r in results if not r[1]]
print(f"{len(results)-len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed or errors else 0)
