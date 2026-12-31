"""Accounts in a real browser on a phone-sized screen: sign up, recovery code, a tracked invitation that shows
who joined, meeting history, hosting from a second phone, Telugu screens, forgotten password and the admin view.

Self-contained: starts the real data Worker on a stand-in database and the TalkWorld server itself.
Usage: python3 test/e2e_accounts.py [port]   (set SHOTS=/some/dir to keep screenshots)"""
import sys, time, re, os, json, subprocess, urllib.request, shutil
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 3413
MOCK = PORT + 87
BASE = f"http://127.0.0.1:{PORT}"
DATA = "/tmp/twdata-accounts"
SHOTS = os.environ.get("SHOTS", "")
SECRET = "e2e-accounts-secret-0123456789abcdef"  # fake, for this test only
PASSWORD = "correct horse 1"
ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"]
errors, results = [], []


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


def get_json(url, data=None):
    req = urllib.request.Request(url, data=json.dumps(data).encode() if data else None,
                                 headers={"content-type": "application/json"} if data else {})
    with urllib.request.urlopen(req, timeout=5) as r:
        return json.loads(r.read().decode() or "{}")


def phone(browser, label):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                              permissions=["camera", "microphone"])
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


def shot(p, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        time.sleep(0.6)  # let toasts and animations settle
        p.screenshot(path=os.path.join(SHOTS, name + ".png"))


def fits(p):
    return p.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1 && [...document.querySelectorAll('.modal')].every(m => m.scrollWidth <= m.clientWidth + 1)")


def fill_field(p, label, value):
    p.locator(".modal label.field", has_text=label).locator("input").first.fill(value)


def open_menu(p, item):
    p.click(".accountbar button")
    p.click(f".menu >> text={item}")


def sign_up(p, name, email):
    p.click(".accountbar button:has-text('Sign in')")
    p.click(".modal button:has-text('Create an account')")
    fill_field(p, "Your name", name)
    fill_field(p, "Email", email)
    fill_field(p, "Password (at least 8 characters)", PASSWORD)
    p.click(".modal button:has-text('Create account')")
    p.wait_for_selector(".code-box", timeout=15000)
    return p.inner_text(".code-box").strip()


procs = []
try:
    shutil.rmtree(DATA, ignore_errors=True)
    env = dict(os.environ, PORT=str(PORT), MEDIA_MODE="direct", DATA_DIR=DATA, TRANSLATE_PROVIDER="none",
               APP_SECRET=SECRET, DATA_URL=f"http://127.0.0.1:{MOCK}")
    procs.append(subprocess.Popen(["node", os.path.join(ROOT, "test/mock-data-server.mjs"), str(MOCK)], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    procs.append(subprocess.Popen(["node", os.path.join(ROOT, "server/index.js")], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    end = time.time() + 15
    while time.time() < end:
        try:
            get_json(BASE + "/api/health"); break
        except Exception:
            time.sleep(0.2)
    time.sleep(0.8)
    check("server says accounts are on", get_json(BASE + "/api/config")["accounts"] == {"enabled": True})

    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=ARGS)

        # ---- sign up
        hctx, host = phone(browser, "host")
        host.goto(BASE + "/meet")
        host.wait_for_selector(".accountbar button:has-text('Sign in')", timeout=8000)
        check("the first screen offers sign in, and still lets a guest start", host.locator("button:has-text('Start a meeting')").count() == 1)
        shot(host, "01-first-screen")
        code = sign_up(host, "Lakshmi", "lakshmi@example.com")
        check("sign up shows a recovery code", bool(re.fullmatch(r"([A-Z2-9]{5}-){3}[A-Z2-9]{5}", code)), code)
        host.keyboard.press("Escape")
        time.sleep(0.3)
        check("the recovery code stays until the person says it is saved", host.locator(".code-box").count() == 1)
        check("the code window fits the phone", fits(host))
        shot(host, "02-recovery-code")
        host.click(".modal button:has-text('I saved it')")
        check("the account button shows the name", "Lakshmi" in host.inner_text(".accountbar"))

        # ---- a meeting with a tracked invitation
        check("the name is filled in from the account", host.input_value("#lb-name") == "Lakshmi")
        host.click("button:has-text('Start a meeting')")
        host.wait_for_url(re.compile(r"/m/TW-"), timeout=15000)
        mid = host.url.split("/m/")[1]
        media_on(host)
        host.click("button:has-text('Start as host')")
        host.wait_for_selector(".room", timeout=15000)
        host.click("button[aria-label='Invite people']")
        host.wait_for_selector("text=Tracked invitations", timeout=8000)
        host.fill("input[aria-label='Name (for example Ravi)']", "Ravi")
        host.click("button:has-text('Create link')")
        host.wait_for_selector(".inv", timeout=8000)
        check("the new link says it was not opened yet", "Not opened yet" in host.inner_text(".inv"))
        link = host.evaluate("id => TW.account.request('GET', '/api/meetings/' + id + '/invites').then(r => r.invites[0].link)", mid)
        check("the link carries its own invitation code", bool(re.fullmatch(rf"/m/{mid}\?i=[a-f0-9]{{24}}", link)), link)

        gctx, guest = phone(browser, "ravi")
        guest.goto(BASE + link)
        guest.wait_for_selector("input[placeholder='Your name']", timeout=8000)
        check("the guest is told the host's account keeps names", "account keeps the meeting name" in guest.inner_text(".pj"))
        check("a guest needs no account", guest.locator(".accountbar").count() == 0)
        guest.fill("input[placeholder='Your name']", "Ravi")
        media_on(guest)
        shot(guest, "03-guest-join")
        guest.click("button:has-text('Join now')")
        guest.wait_for_selector(".room", timeout=15000)
        time.sleep(0.8)
        host.click("button:has-text('Refresh')")
        waitfn(host, "document.querySelector('.inv-status.good') && document.querySelector('.inv-status.good').innerText.includes('Ravi')", 8000)
        check("the host sees that Ravi joined with that link", True)
        host.locator(".invites").scroll_into_view_if_needed()
        shot(host, "04-invitation-joined")

        # ---- the same person on a second phone can host
        p2ctx, second = phone(browser, "second-phone")
        second.goto(BASE + "/meet")
        second.click(".accountbar button:has-text('Sign in')")
        fill_field(second, "Email", "lakshmi@example.com")
        fill_field(second, "Password", "wrong password")
        second.click(".modal button.primary")
        waitfn(second, "document.querySelector('.modal .err').innerText.includes('not correct')", 15000)
        check("a wrong password is refused with a clear message", True)
        fill_field(second, "Password", PASSWORD)
        second.click(".modal button.primary")
        second.wait_for_selector(".accountbar button:has-text('Lakshmi')", timeout=15000)
        second.goto(f"{BASE}/m/{mid}")
        second.wait_for_selector("button:has-text('Start as host')", timeout=8000)
        check("the second phone is recognised as the host", "signed in" in second.inner_text(".pj"))
        media_on(second)
        second.click("button:has-text('Start as host')")
        second.wait_for_selector(".room", timeout=15000)
        waitfn(second, "TW.app.state.room && TW.app.state.room.isHost", 8000)
        second.click("button[aria-label='Invite people']")
        second.wait_for_selector(".inv-status.good", timeout=8000)
        check("the second phone has the host's tools", True)
        second.close()

        # ---- history
        host.evaluate("() => TW.app.state.room.leave && null")
        host.goto(BASE + "/meet")
        host.wait_for_selector(".accountbar button:has-text('Lakshmi')", timeout=8000)
        open_menu(host, "My meetings")
        waitfn(host, "document.querySelector('.hist') && document.querySelector('.hist').innerText.includes('Ravi')", 8000)
        hist = host.inner_text(".hist")
        check("history shows the meeting, who joined and the invitation count", mid in hist and "Ravi" in hist and "Invited" in hist and "Joined" in hist, hist)
        check("the history window fits the phone", fits(host))
        shot(host, "05-my-meetings")
        host.click(".modal button:has-text('Close')")

        # ---- Telugu screens
        host.select_option("select.langpick", "te")
        time.sleep(0.5)
        open_menu(host, "నా మీటింగ్‌లు")
        waitfn(host, "document.querySelector('.hist') && document.querySelector('.modal').innerText.includes('నా మీటింగ్‌లు')", 8000)
        check("the history window is in Telugu", "చేరారు" in host.inner_text(".modal"), host.inner_text(".modal"))
        shot(host, "06-telugu-my-meetings")
        host.click(".modal .acts button")
        open_menu(host, "ఖాతా")
        host.wait_for_selector(".modal", timeout=5000)
        check("the account window is in Telugu and fits", "పాస్‌వర్డ్ మార్చండి" in host.inner_text(".modal") and fits(host), host.inner_text(".modal"))
        shot(host, "07-telugu-account")
        host.click(".modal .acts button")
        host.select_option("select.langpick", "en")
        time.sleep(0.4)

        # ---- forgotten password
        open_menu(host, "Sign out")
        host.wait_for_selector(".accountbar button:has-text('Sign in')", timeout=8000)
        host.click(".accountbar button:has-text('Sign in')")
        host.click(".modal button:has-text('Forgot password?')")
        fill_field(host, "Email", "lakshmi@example.com")
        fill_field(host, "Recovery code", code.lower())
        fill_field(host, "New password", "brand new pass 2")
        host.click(".modal button:has-text('Set new password')")
        host.wait_for_selector(".code-box", timeout=15000)
        check("the recovery code sets a new password and gives a new code", host.inner_text(".code-box").strip() != code)
        host.click(".modal button:has-text('I saved it')")

        # ---- admin
        bctx, boss = phone(browser, "boss")
        boss.goto(BASE + "/meet")
        sign_up(boss, "Boss", "boss@example.com")
        boss.click(".modal button:has-text('I saved it')")
        boss.click(".accountbar button")
        check("a normal account has no admin item", boss.locator(".menu >> text=Admin").count() == 0)
        boss.keyboard.press("Escape")
        get_json(f"http://127.0.0.1:{MOCK}/__test/admin", {"email": "boss@example.com"})
        boss.reload()
        boss.wait_for_selector(".accountbar button:has-text('Boss')", timeout=8000)
        time.sleep(1.0)
        open_menu(boss, "Admin")
        waitfn(boss, "document.querySelectorAll('.modal .inv').length >= 2", 8000)
        check("the admin sees the numbers and both accounts", "lakshmi@example.com" in boss.inner_text(".modal") and "Users" in boss.inner_text(".modal"))
        boss.click(".modal .inv:has-text('lakshmi@example.com') button")
        waitfn(boss, "document.querySelector('.modal').innerText.includes('Turned off')", 8000)
        check("the admin can turn an account off", True)
        shot(boss, "08-admin")
        host.reload()
        host.wait_for_selector(".accountbar button:has-text('Sign in')", timeout=8000)
        check("the turned-off account is signed out", True)

        browser.close()
except Exception as e:
    check("the run finished", False, repr(e))
finally:
    for p in procs:
        p.terminate()

# the wrong password above is meant to be refused; nothing else may fail
bad = [e for e in errors if not re.search(r"status of 401", e)]
check("no errors in the browser console", not bad, bad[:5])
failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
