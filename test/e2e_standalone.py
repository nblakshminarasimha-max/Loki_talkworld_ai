"""Standalone demo (single HTML file opened from disk): 3 tabs of one browser, plus sandboxed-iframe safety."""
import sys, time, re, os
from playwright.sync_api import sync_playwright

FILE = "file://" + os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "dist/talkworld-meet.html")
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

def tab(ctx, label):
    p = ctx.new_page()
    p.on("console", lambda m: errors.append(f"[{label}] {m.text}") if m.type == "error" else None)
    p.on("pageerror", lambda e: errors.append(f"[{label}] pageerror {e}"))
    return p

def media_on(p):
    # the app auto-starts the preview when this browser already allowed camera/mic before
    time.sleep(0.5)
    if p.locator("button:has-text('Turn on camera & mic')").is_visible():
        p.click("button:has-text('Turn on camera & mic')")
    waitfn(p, "document.querySelector('.preview video') && document.querySelector('.preview video').videoWidth > 0", 10000)

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)
    ctx = browser.new_context(viewport={"width": 1100, "height": 760}, permissions=["camera", "microphone"])
    host = tab(ctx, "host")
    host.goto(FILE)
    host.wait_for_selector("button:has-text('Start a meeting')")
    check("demo note is shown", host.locator(".note:has-text('Demo')").count() >= 1)
    host.fill("#lb-name", "Hostess")
    host.click("button:has-text('Start a meeting')")
    host.wait_for_selector("button:has-text('Start as host')")
    mid = re.search(r"#/m/(TW-[A-Z0-9]{6})", host.url).group(1)
    check("link carries meeting id in the hash", True, mid)
    media_on(host)
    host.click("button:has-text('Start as host')")
    host.wait_for_selector(".room", timeout=10000)
    host.click("#cb-more")
    demo_menu = host.inner_text(".menu")
    host.keyboard.press("Escape")
    check("offline demo does not offer server translation (and shows no broken button)", "Translate for me" not in demo_menu, demo_menu[:200])

    ga = tab(ctx, "alice")
    ga.goto(FILE + "#/m/" + mid)
    ga.fill("input[placeholder='Your name']", "Alice")
    media_on(ga)
    ga.click("button:has-text('Join now')")
    ga.wait_for_selector(".room", timeout=10000)
    gb = tab(ctx, "bob")
    gb.goto(FILE + "#/m/" + mid)
    gb.fill("input[placeholder='Your name']", "Bob")
    media_on(gb)
    gb.click("button:has-text('Join now')")
    gb.wait_for_selector(".room", timeout=10000)

    for p, label in ((host, "host"), (ga, "alice"), (gb, "bob")):
        waitfn(p, "document.querySelectorAll('.tile.cam').length === 3", 15000)
        try:
            waitfn(p, "[...document.querySelectorAll('.tile.cam:not(.cam-off) video')].filter(v => v.videoWidth > 0).length >= 3", 20000)
            check(f"standalone: {label} sees 3 live videos", True)
        except Exception as e:
            check(f"standalone: {label} sees 3 live videos", False, str(e)[:160])

    # chat + reaction + hand + host mute + groups
    ga.click("#cb-chat")
    ga.fill("textarea[aria-label='Message']", "hi from alice <3")
    ga.keyboard.press("Enter")
    host.wait_for_selector(".toast:has-text('Alice')", timeout=5000)
    check("standalone: chat works", True)
    gb.click("#cb-react"); gb.click(".react-bar button:has-text('🔥')")
    host.wait_for_selector(".float-emoji:has-text('🔥')", timeout=5000)
    check("standalone: reactions work", True)
    ga.keyboard.press("Escape")
    ga.click("#cb-hand")
    host.wait_for_selector(".tile:has-text('Alice') .badges:has-text('✋')", timeout=6000)
    check("standalone: raise hand works", True)
    host.click("#cb-people")
    host.click("button[aria-label='Mute Alice']")
    waitfn(ga, "document.querySelector('#cb-mic').classList.contains('off')", 6000)
    check("standalone: host mute works", True)
    host.keyboard.press("Escape")
    host.click("#cb-more"); host.click("button:has-text('Groups')")
    host.click("button:has-text('Auto-split')")
    host.wait_for_selector(".panel .card:has-text('Group 1')")
    host.click("button:has-text('Start group rooms')")
    ga.wait_for_selector(".topbar .pill:has-text('Group')", timeout=15000)
    gb.wait_for_selector(".topbar .pill:has-text('Group')", timeout=15000)
    check("standalone: group rooms move people", True)
    host.click("button:has-text('Bring everyone back')")
    waitfn(ga, "document.querySelectorAll('.tile.cam').length === 3", 20000)
    waitfn(gb, "document.querySelectorAll('.tile.cam').length === 3", 20000)
    check("standalone: everyone returns to main room", True)
    # meeting record in the demo: a private message is noted as who -> whom, never the words
    if not ga.locator("select[aria-label='Send to']").count(): ga.click("#cb-chat")
    ga.select_option("select[aria-label='Send to']", label="🔒 Bob (private)")
    ga.fill("textarea[aria-label='Message']", "demo secret words")
    ga.keyboard.press("Enter")
    if not gb.locator(".msgs").count(): gb.click("#cb-chat")
    gb.wait_for_selector(".msg:has-text('demo secret words')", timeout=8000)
    host.click("#cb-more"); host.click(".menu >> text=Meeting record")
    waitfn(host, "document.querySelector('aside.panel') && document.querySelector('aside.panel').innerText.includes('Alice ↔ Bob')", 12000)
    rp = host.inner_text("aside.panel")
    check("standalone: record shows who chatted privately with whom", "Alice ↔ Bob" in rp and "Hostess" in rp and "Bob" in rp, rp[:300])
    check("standalone: record has the public chat but not the private words", "hi from alice" in rp and "demo secret words" not in rp, rp[:500])
    check("standalone: guest cannot open the record", "Meeting record" not in (ga.click("#cb-more") or ga.inner_text(".menu")))
    ga.keyboard.press("Escape")
    host.click("#cb-people"); host.click("button[aria-label='Remove Bob']"); host.click(".modal button:has-text('Remove')")
    gb.wait_for_selector("text=You were removed", timeout=8000)
    check("standalone: remove works", True)
    host.click("#cb-leave"); host.click(".modal button:has-text('End meeting for everyone')")
    ga.wait_for_selector("text=Meeting ended", timeout=8000)
    check("standalone: end for everyone works", True)

    # unknown code in demo
    x = tab(ctx, "unknown")
    x.goto(FILE + "#/m/TW-ZZZZZZ")
    x.wait_for_selector("text=Meeting not found", timeout=8000)
    check("standalone: unknown meeting is explained", True)

    # ---- sandboxed iframe (like a preview pane): no storage, no BroadcastChannel, no camera
    import tempfile, os
    wrap_path = os.path.join(tempfile.mkdtemp(prefix="twwrap"), "wrap.html")
    open(wrap_path, "w", encoding="utf-8").write(
        '<!doctype html><iframe id="f" sandbox="allow-scripts" src="' + FILE + '" style="width:900px;height:700px;border:0"></iframe>')
    sctx = browser.new_context(viewport={"width": 1000, "height": 760})
    wrapper = sctx.new_page()
    wrapper.on("console", lambda m: errors.append("[sandbox] " + m.text) if m.type == "error" else None)
    wrapper.on("pageerror", lambda e: errors.append("[sandbox] pageerror: " + str(e)))
    wrapper.goto("file://" + wrap_path)
    fr = wrapper.frame_locator("#f")
    fr.locator("button:has-text('Start a meeting')").wait_for(timeout=10000)
    check("sandbox: app still loads and renders", True)
    # storage is unavailable in an opaque-origin frame: the app must fall back to memory and still work
    fr.locator("#lb-name").fill("Sandy")
    fr.locator("button:has-text('Start a meeting')").last.click()
    fr.locator("button:has-text('Join now'), button:has-text('Turn on camera')").first.wait_for(timeout=15000)
    check("sandbox: a meeting can be created and the prejoin screen opens", True)
    check("sandbox: shows the meeting code", fr.locator("text=/TW-[A-Z0-9]{6}/").count() >= 1)
    sctx.close()
    browser.close()

print("\nconsole/page errors:", len(errors))
for e in errors: print("  ", e)
failed = [r for r in results if not r[1]]
print(f"{len(results)-len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed or errors else 0)
