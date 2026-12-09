"""Meeting record: who joined/left, public chat, WHO wrote privately to WHOM (never the text), host-only panel,
downloads (.txt/.csv), guest video-recording policy, record on/off, auto-save when the host ends the meeting."""
import sys, time, re, os, glob
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3111"
DATA = sys.argv[2] if len(sys.argv) > 2 else "/tmp/twdata"
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"]
errors, results = [], []
SECRET = "SECRET-WORDS-4711"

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

def join_guest(browser, mid, name):
    ctx, p = user(browser, name)
    p.goto(f"{BASE}/m/{mid}")
    p.fill("input[placeholder='Your name']", name)
    notice = p.inner_text(".card")
    media_on(p)
    p.click("button:has-text('Join now')")
    p.wait_for_selector(".room", timeout=15000)
    return ctx, p, notice

def menu_text(p):
    p.click("#cb-more")
    t = p.inner_text(".menu")
    p.keyboard.press("Escape")
    time.sleep(0.2)
    return t

def send(p, text, to=None):
    p.click("#cb-chat") if not p.locator("textarea[aria-label='Message']").count() else None
    if to is not None:
        p.select_option("select[aria-label='Send to']", label=to)
    p.fill("textarea[aria-label='Message']", text)
    p.keyboard.press("Enter")

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)
    hctx, host = user(browser, "host")
    host.goto(BASE + "/meet")
    host.fill("#lb-name", "Hostess")
    host.click("button:has-text('Start a meeting')")
    host.wait_for_url(re.compile(r"/m/TW-"))
    mid = host.url.split("/m/")[1]
    media_on(host)
    check("host sees the record notice before joining", "A record is kept for you" in host.inner_text(".card"))
    host.click("button:has-text('Start as host')")
    host.wait_for_selector(".room", timeout=15000)

    actx, asha, notice_a = join_guest(browser, mid, "Asha")
    rctx, ravi, _ = join_guest(browser, mid, "Ravi")
    check("guest is told about the record before joining", "keeps a record of who joins" in notice_a and "never saved" in notice_a, notice_a[:200])
    for p in (host, asha, ravi):
        waitfn(p, "document.querySelectorAll('.tile.cam video').length >= 3", 20000)
    check("three people are in a live meeting", True)
    asha.click("#cb-chat")
    check("everyone gets a system notice in the chat", "keeps a record" in asha.inner_text(".msg.sys"), asha.inner_text(".msgs"))
    check("chat panel shows the privacy hint", "Private message text is never saved" in asha.inner_text(".panel"))

    # ---- chatting
    send(asha, "hello all from Asha")
    ravi.click("#cb-chat")
    ravi.wait_for_selector(".msg:has-text('hello all from Asha')", timeout=8000)
    send(asha, SECRET, to="🔒 Ravi (private)")
    ravi.wait_for_selector(f".msg:has-text('{SECRET}')", timeout=8000)
    send(ravi, "private reply", to="🔒 Asha (private)")
    asha.wait_for_selector(".msg:has-text('private reply')", timeout=8000)
    send(asha, "one more private", to="🔒 Ravi (private)")
    ravi.wait_for_selector(".msg:has-text('one more private')", timeout=8000)
    send(ravi, "public from Ravi", to="👥 Everyone")
    asha.wait_for_selector(".msg:has-text('public from Ravi')", timeout=8000)
    check("people could chat publicly and privately as before", True)
    host_html = host.content()
    check("the host does not see private text in their own page", SECRET not in host_html)

    # ---- host opens the record
    host.click("#cb-more")
    host.click(".menu >> text=Meeting record")
    host.wait_for_selector("aside.panel", timeout=5000)
    waitfn(host, "document.querySelector('aside.panel') && document.querySelector('aside.panel').innerText.includes('Asha ↔ Ravi')", 12000)
    panel = host.inner_text("aside.panel")
    check("record lists who chatted privately with whom (Asha ↔ Ravi)", "Asha ↔ Ravi" in panel, panel[:400])
    check("record counts the private messages (3)", re.search(r"Asha ↔ Ravi[\s\S]{0,200}?3", panel) is not None, panel[:400])
    check("record lists all three people", all(n in panel for n in ("Hostess", "Asha", "Ravi")))
    check("record shows the public chat words", "hello all from Asha" in panel)
    check("record never shows private words", SECRET not in panel and "private reply" not in panel and "one more private" not in panel, panel[:600])
    check("record has the explanation about private text", "never saved" in panel)

    # ---- downloads
    with host.expect_download(timeout=10000) as d1:
        host.click("aside.panel button:has-text('Save as text')")
    txt = open(d1.value.path(), encoding="utf-8").read()
    check("text record file name", d1.value.suggested_filename.startswith("TalkWorld-record-" + mid) and d1.value.suggested_filename.endswith(".txt"), d1.value.suggested_filename)
    check("text record: people, pairs and counts", "Asha <-> Ravi: 3 messages" in txt and "Hostess (host)" in txt and "PUBLIC CHAT: 2 messages" in txt, txt[:900])
    check("text record: public words kept", "Asha wrote: hello all from Asha" in txt and "Ravi wrote: public from Ravi" in txt)
    check("text record: private text NOT in the file", SECRET not in txt and "private reply" not in txt)
    check("text record: private lines say text not saved", "sent a private message to Ravi (" in txt and "text not saved" in txt)
    with host.expect_download(timeout=10000) as d2:
        host.click("aside.panel button:has-text('Save as spreadsheet')")
    raw = open(d2.value.path(), "rb").read()
    csv = raw.decode("utf-8")
    check("csv has Excel BOM and header", raw[:3] == b"\xef\xbb\xbf" and csv.lstrip("\ufeff").startswith("date,time,event,person,with,details"), csv[:120])
    check("csv has a private-message row without text", re.search(r"private message,Asha,Ravi,\d+ characters \(text not saved\)", csv) is not None and SECRET not in csv, csv[:600])
    check("csv file name", d2.value.suggested_filename.endswith(".csv"), d2.value.suggested_filename)

    # ---- the record is saved on the server for the host (and no private text there either)
    time.sleep(5.5)
    files = glob.glob(os.path.join(DATA, "*log*"))
    blob = "".join(open(f, encoding="utf-8", errors="ignore").read() for f in files)
    check("server saved the record to disk", mid in blob and "hello all from Asha" in blob, (files, blob[:200]))
    check("server file has no private text", SECRET not in blob and "private reply" not in blob)

    # ---- guests cannot see or fetch it
    check("guest menu has no Meeting record item", "Meeting record" not in menu_text(asha))
    code = asha.evaluate("""async (mid) => { const r = await fetch('/api/meetings/' + mid + '/host/log', { headers: { 'x-host-key': 'guess' } }); return r.status; }""", mid)
    check("guest cannot read the record through the API", code == 403, code)

    # ---- video recording policy
    check("guest menu has no Record item by default", "Record meeting" not in menu_text(asha), menu_text(asha))
    check("host menu has the Record item", "Record meeting" in menu_text(host))
    host.click("#cb-more"); host.click(".menu >> text=Meeting record")  # panel was open: this toggles it closed
    time.sleep(0.3)
    if not host.locator("aside.panel").count():
        host.click("#cb-more"); host.click(".menu >> text=Meeting record")
    host.wait_for_selector("aside.panel")
    host.click("aside.panel label:has-text('Let guests record video')")
    waitfn(asha, "document.body.innerText.includes('allows everyone to record')", 8000)
    check("guests are told when the host allows recording", True)
    check("guest now has the Record item", "Record meeting" in menu_text(asha))
    asha.click("#cb-more"); asha.click(".menu >> text=Record meeting")
    asha.wait_for_selector(".pill.rec:visible", timeout=5000)
    waitfn(host, "document.body.innerText.includes('started recording this meeting')", 8000)
    check("a guest's recording is announced to everyone", True)
    time.sleep(3)
    with asha.expect_download(timeout=25000) as d3:
        host.click("aside.panel label:has-text('Let guests record video')")
    check("switching it off stops the guest's recording and saves it for them", d3.value.suggested_filename.endswith(".webm") and os.path.getsize(d3.value.path()) > 5000, d3.value.suggested_filename)
    waitfn(asha, "document.body.innerText.includes('Only the host can record')", 8000)
    check("guest menu is back to no Record item", "Record meeting" not in menu_text(asha))

    # ---- record off
    host.click("aside.panel label:has-text('Keep the meeting record')")
    waitfn(asha, "document.body.innerText.includes('turned the meeting record off')", 8000)
    check("everyone is told when the record is switched off", True)
    before = host.inner_text("aside.panel")
    send(asha, "this line must not be recorded")
    time.sleep(1.5)
    host.click("aside.panel button:has-text('Refresh')")
    time.sleep(1)
    after = host.inner_text("aside.panel")
    check("nothing is noted while the record is off", "this line must not be recorded" not in after)
    host.click("aside.panel label:has-text('Keep the meeting record')")
    waitfn(ravi, "document.body.innerText.includes('turned the meeting record on')", 8000)
    check("and people are told when it is on again", True)

    # ---- leaving: button and closing the tab
    asha.click("#cb-leave")
    asha.click("button:has-text('Leave meeting')")
    waitfn(asha, "!document.querySelector('.room')", 8000)
    ravi.close(run_before_unload=True)
    waitfn(host, """() => { host_ok = true; return true; }""", 1000) if False else None
    def left_both():
        host.click("aside.panel button:has-text('Refresh')")
        time.sleep(0.6)
        t = host.inner_text("aside.panel")
        return t.count("left ") >= 2
    end = time.time() + 15
    ok = False
    while time.time() < end and not ok:
        ok = left_both()
    check("leaving (button) and closing the tab are both recorded", ok, host.inner_text("aside.panel")[:700])

    # ---- ending the meeting saves the record automatically for the host
    host.keyboard.press("Escape")
    host.click("#cb-leave")
    with host.expect_download(timeout=15000) as d4:
        host.click("button:has-text('End meeting for everyone')")
    end_txt = open(d4.value.path(), encoding="utf-8").read()
    check("ending the meeting downloads the record", d4.value.suggested_filename.startswith("TalkWorld-record-") and "ended the meeting for everyone" in end_txt and "Asha <-> Ravi: 3 messages" in end_txt, end_txt[-400:])
    check("the final record still has no private text", SECRET not in end_txt)
    check("closing the tab left a time for Ravi too", re.search(r"Ravi: joined \d\d:\d\d:\d\d, left \d\d:\d\d:\d\d, stayed", end_txt) is not None, end_txt[:700])
    check("no left-line is missing for Asha", re.search(r"Asha: joined \d\d:\d\d:\d\d, left \d\d:\d\d:\d\d, stayed", end_txt) is not None, end_txt[:700])

    errs = [e for e in errors if not re.search(r"favicon|net::ERR_ABORTED|Failed to load resource", e)]
    check("no console errors", not errs, errs[:5])
    browser.close()

bad = [r for r in results if not r[1]]
print(f"\n{len(results) - len(bad)}/{len(results)} checks passed")
sys.exit(1 if bad else 0)
