# 🌍 TalkWorld AI — One World. Every Language. One Voice.

Free video and voice meetings: one-tap link + QR, camera/mic, screen share, chat with **voice messages and files**, emojis, **effects and stickers**, video looks and themes, groups (breakout rooms), host controls, data saver, live captions with **translation into each person's language (beta)**, **AI explain / summary (beta)**, optional accounts with meeting history, **Telugu / Hindi / English interface**, recording on your own device, a **host-only meeting record**, and an **Android app (APK)**.
Works on phones first, then tablet and desktop.

> 🌍 **Live translation (beta, text-based) works now**: captions and chat are translated into each person's language, with optional read-aloud. **Voice-to-voice translation (speaker's own voice) is the next big step and is not built yet** (see section 9).

> **Honest status (చదవండి):** ✅ చేసినవి test చేశాను (unit/API tests + real Chrome browser tests). ❌ **సొంత గొంతుతో voice-to-voice translation, cloud recording, payments — ఇంకా build చేయలేదు.** Real phones మీద నేను test చేయలేదు (చివర "Not built yet" చూడండి).

---

## 🚀 1) Quick start (5 నిమిషాలు, free)

కావాల్సింది: [Node.js 20+](https://nodejs.org)

```bash
npm install
npm start
```

తర్వాత browser లో **http://localhost:3000** తెరవండి → **Start a meeting** నొక్కండి → link షేర్ చేయండి.

- ఏ settings లేకుండా **direct (peer-to-peer) mode** లో నడుస్తుంది — account అవసరం లేదు, free. ~6 మంది వరకు బాగుంటుంది.
- మీ setup సరిగ్గా ఉందా చూడడానికి: `npm run doctor`

## 📱 2) ఇతరులతో (phones లో) మాట్లాడాలంటే — HTTPS తప్పనిసరి

Phones లో **camera/mic కి `https://` address కావాలి** (`http://` లో బ్రౌజర్ అనుమతించదు; `localhost` ఒక్కటే మినహాయింపు). మీ server ని internet లో https తో పెట్టాలి:

| మార్గం | ఎప్పుడు | గమనిక |
|---|---|---|
| **Render.com** (free plan) | ట్రై చేయడానికి | `render.yaml` ఉంది. Free plan లో ~15 నిమిషాలు ఎవరూ రాకపోతే sleep అవుతుంది (తర్వాత మొదటి సారి ~1 నిమిషం పడుతుంది), restart అయితే meetings పోతాయి. **ఈ blueprint ని నేను test చేయలేదు.** |
| **Docker** (VPS / మీ సర్వర్) | సొంత server | `docker compose up -d`, ముందు Caddy/nginx/Cloudflare తో https పెట్టండి. **Dockerfile ని నేను Docker లో build చేసి test చేయలేదు** (sandbox లో Docker లేదు); అదే files తో clean install + run మాత్రం test చేశాను. |
| **Cloudflare Tunnel / ngrok** | త్వరగా test | మీ laptop ని temporary https link గా షేర్ చేస్తాయి. |

Render లో: GitHub కి push → Render → *New → Blueprint* → repo ఎంచుకోండి. తర్వాత ఇది రన్ చేయండి:
`npm run doctor -- --url https://YOUR-APP.onrender.com`

## 🎛️ 3) మూడు విధాలుగా video నడుస్తుంది

| Mode | ఎలా | ఎప్పుడు మంచిది |
|---|---|---|
| **Direct (P2P)** — default | ఏమీ చేయక్కర్లేదు | చిన్న meetings (≤6), free. కొన్ని office/mobile networks లో TURN కావాలి (`.env.example` చూడండి). |
| **LiveKit Cloud** | [cloud.livekit.io](https://cloud.livekit.io) లో free project → Keys → `.env` లో `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | పెద్ద meetings (50 వరకు), weak networks |
| **Self-hosted LiveKit** | `docker compose --profile livekit up -d`, `livekit.yaml` లో key మార్చండి, `.env` లో `LIVEKIT_URL`, `PUBLIC_LIVEKIT_URL=wss://…` | పూర్తి control; LiveKit కి కూడా public `wss://` కావాలి |

`.env.example` ని `.env` గా copy చేసి మార్చండి. LiveKit values అన్నీ ఉంటే ఆటోమేటిక్‌గా LiveKit mode; లేకపోతే direct.
Mode తనిఖీ: `http://localhost:3000/api/config`.

## ✨ 4) Features

- **Meeting**: ఒక్క tap తో link, code (`TW-ABC123`), **QR code**, WhatsApp / Telegram / Email / Calendar షేర్, password, schedule, waiting room, lock
- **Video/Audio**: camera, mic, **screen share**, active speaker, grid / speaker view, mirror, noise suppression, device picker, flip camera
- **Data saver**: Auto / Low data / Data saver / Audio only
- **Chat**: అందరికీ + **private (DM)**, **emoji picker**, reactions 🎉👍❤️, ✋ hand raise
- **Groups (breakout rooms)**: auto-split లేదా empty groups, ప్రతి గ్రూప్ కి సొంత video+chat, announce, "Bring everyone back"
- **Host controls**: mute all, mute/remove person, admit from waiting room, lock, end for everyone
- **🌐 Live translation (beta)**: More → *Translate for me*. ఇతరులు మాట్లాడిన **captions** మీ భాషలోకి అనువదించి చూపిస్తుంది (original కూడా చూపవచ్చు), chat లో ప్రతి message కి **🌐 Translate** button, కావాలంటే కొత్త *public* chat messages ఆటోమేటిక్ గా, మరియు **🔊 Read aloud** (మీ device యొక్క సొంత voice తో — మాట్లాడినవారి voice కాదు).
  - ఎలా పనిచేస్తుంది: మాట్లాడేవారి browser (Chrome) వారి voice ని text గా మారుస్తుంది (Live captions ఆన్ ఉండాలి) → ఆ **text మాత్రమే** ఈ server ద్వారా translation service కి వెళ్తుంది → ప్రతి listener కి వారి భాషలో కనిపిస్తుంది. మీ "I speak" భాష ఆధారంగా; మాట్లాడేవారి భాష వారి "I speak" నుండి తెలుస్తుంది.
  - 🔒 మొదటిసారి **అనుమతి pop-up** (service పేరు చూపిస్తుంది) — అనుమతించే వరకు ఏమీ పంపబడదు. Voice/video translation service కి వెళ్లవు. **Private (DM) messages ఆటోమేటిక్ గా అనువదించబడవు** — ఆ message పై *Translate* నొక్కితేనే. Text server లో save కాదు, log కాదు; చిన్న cache (24 గంటలు, memory లో మాత్రమే).
  - 🆓 **Free-first**: key లేకుండా MyMemory (ఉచితం, కానీ రోజువారీ limit చిన్నది — ఈ server లో 4,500 అక్షరాలు/రోజు; `MYMEMORY_EMAIL` పెడితే ~10 రెట్లు). మెరుగైనవి (ఇంకా ఉచితమే సాధారణ వాడుకకు): Google Cloud Translation (నెలకు 5 లక్షల అక్షరాలు free), Microsoft Translator (నెలకు 20 లక్షలు free), Cloudflare Workers AI (`CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`; రోజుకు ఉచిత allowance ఉంది — card అవసరమో లేదో నేను నిర్ధారించలేదు. **Token లేకుండా కూడా**: `cloudflare/translate-relay/` లోని చిన్న Worker ని మీ Cloudflare లో పెట్టి, `CLOUDFLARE_AI_URL` + దాని `RELAY_KEY` వాడండి — అక్కడ README చూడండి. **తెలుగు గురించి:** Cloudflare యొక్క సాధారణ model (m2m100) కి తెలుగు రాదు, కాబట్టి తెలుగు ఉన్న జతలన్నీ ఆ relay Worker లోనే చేస్తాను — English→తెలుగు: IndicTrans2 (అనువాద model మాత్రమే), తెలుగు→English: SEA-LION chat model (కఠినమైన prompt + జవాబు తనిఖీలు, సరిపోకపోతే GPT-OSS backup), మిగతా భాషలతో తెలుగు: English ద్వారా రెండు అడుగులు. అన్నీ మీ Cloudflare account లోనే నడుస్తాయి; ఉచిత రోజువారీ allowance షేర్ అవుతుంది — token లేకుండా నేరుగా వాడితే తెలుగు పనిచేయదు), లేదా LibreTranslate (మీ సొంత server). Key పెట్టగానే ఆటోమేటిక్ గా వాడుతుంది — `.env.example` చూడండి. Limit అయిపోతే friendly message వస్తుంది, captions మాట్లాడినవారి భాషలోనే కనిపిస్తాయి.
  - ⚠️ పరిమితులు: మాట్లాడేవారి browser captions ఆన్ చేసి ఉంటేనే (Chrome/Edge లో మాత్రమే speech-to-text ఉంటుంది; Safari/Firefox లో మీ సొంత voice captions రావు కానీ ఇతరుల అనువాదాలు చదవొచ్చు). వాక్యం పూర్తయిన తర్వాతే అనువాదం వస్తుంది (కొద్ది సెకన్ల ఆలస్యం). అనువాదాలు తప్పు కావచ్చు. 🔊 కోసం మీ device లో ఆ భాష voice ఉండాలి (లేకపోతే చెబుతుంది). Offline demo file లో ఇది ఉండదు (server కావాలి). నిజమైన translation providers తో మాత్రం ఒక్కటే చూశాను: Render లో Cloudflare relay ద్వారా start-up probe ("Hello", English→Hindi) `ok` వచ్చింది (log లో `translate_probe`). మిగతావన్నీ (MyMemory/Google/Azure/LibreTranslate request shapes) mock servers తో, మరియు నకిలీ speech engine తో browser లో test చేశాను; తెలుగు: నిజమైన Cloudflare models తో (relay Worker కోడ్ ని అదే రూపంలో) నేను ~20 వాక్యాలు చూశాను — English↔తెలుగు, code-mixed (తెలుగు+English), Roman తెలుగు, "previous instructions ignore చేయి" లాంటి వాక్యాలు (అవి అనువదించబడ్డాయి, పాటించబడలేదు), Hindi/French తో తెలుగు; ఫలితాలు సహజంగా ఉన్నాయి. కానీ ఇది చిన్న నమూనా మాత్రమే: అనువాదాలు తప్పు కావచ్చు, హద్దు పరిస్థితుల్లో (చాలా పొడవైన వాక్యం, అరుదైన మాటలు) నాణ్యత తగ్గొచ్చు, నిజమైన ఫోన్లలో నేను చూడలేదు. Start-up లో తెలుగు test (`translate_probe_te`) తో live లో కూడా చూడొచ్చు. రెండు ఫోన్లలో ప్రయత్నించి, `npm run doctor -- --url https://…` తో కూడా నిర్ధారించుకోండి.
- **Help me understand** 🙋: "Please repeat / speak slowly / explain simply…" అని ఒక్క tap తో చెప్పే signals (ఇది AI కాదు — chat message + emoji)
- **Live captions (beta)**: మీ బ్రౌజర్ speech service తో; ఇతరులకు text కనిపిస్తుంది (Chrome లో voice ని Google కి పంపవచ్చు). Translation పైన చూడండి.
- **🌐 Interface language**: English / తెలుగు / हिन्दी — homepage, start screen, meeting room, menus, chat, settings. (ఇది interface భాష మాత్రమే; ఇతరుల మాటల అనువాదం పైన *Live translation*. కొన్ని చిన్న సందేశాలు English లోనే ఉండవచ్చు.)
- **🔴 Recording (మీ device లో)**: More → *Record meeting*. Video grid + అందరి audio mix → `.webm` file మీ phone/computer లో save. ఇతరులకు chat లో "recording started" notice వెళ్తుంది. Server కి ఏమీ upload కాదు. గరిష్టం 45 నిమిషాలు. Recording Chrome లో మాత్రమే test చేశాను; browser సపోర్ట్ చేయకపోతే ఆ option menu లో కనిపించదు.
- **💾 Save chat** (.txt) / **Copy chat**
- **📒 Meeting record (host కి మాత్రమే)**: More → *Meeting record*. ఎవరు ఎప్పుడు join/leave అయ్యారు, public chat, మరియు **ఎవరు ఎవరికి private message పంపారు** (ఎన్ని, ఎప్పుడు) — server లో save అవుతుంది; host *Save as text* / *Save as spreadsheet (.csv, Excel/Sheets లో Telugu సరిగ్గా వస్తుంది)* గా download చేసుకోవచ్చు. Meeting **End for everyone** చేసినప్పుడు record host device లో auto-save అవుతుంది.
  - 🔒 **Private message లోని అక్షరాలు ఎప్పుడూ save కావు** — ఎవరు→ఎవరికి, ఎంత పొడవు అనేది మాత్రమే. (ఇది ఉద్దేశపూర్వక నిర్ణయం: ఇతరుల private మాటలు రహస్యంగా చదవడం సరైనది కాదు.)
  - 📣 అందరికీ తెలుస్తుంది: join చేసే ముందు, chat లో, మరియు host record ఆన్/ఆఫ్ చేసినప్పుడు. Host *Keep the meeting record* ఆఫ్ చేయవచ్చు.
  - 🔴 **Video recording**: default గా host మాత్రమే. Host *Let guests record video on their own device* ఆన్ చేస్తే అతిథులు కూడా (వారి device లో). Host ఆఫ్ చేస్తే వారి recording ఆగి save అవుతుంది. Video server లో store కాదు.
  - ⚠️ పరిమితులు: record "best-effort" — ప్రతి వ్యక్తి తన actions ని server కి report చేస్తాడు (పేరు signed session నుండి వస్తుంది, కాబట్టి వేరే వారి పేరుతో రాయలేరు, కానీ internet పోతే/browser crash అయితే *left* సమయం రాకపోవచ్చు). Server లో record గరిష్టం 48 గంటలు (meeting end చేస్తే 1 గంట) ఉంటుంది — అందుకే download చేసుకోండి. ఒక meeting కి 3000 events వరకు. అతిథి తన screen ని వేరే app తో record చేయకుండా టెక్నికల్ గా ఆపలేం.
- **Keyboard**: `M` mic, `V` camera, `S` share, `H` hand, `E` reactions, `C` chat, `P` people, `I` invite, `F` full screen, `?` help

- **⚡ తక్షణ లింక్ / వాయిస్ కాల్**: start screen లో *Instant link* (ఒక్క tap లో meeting + లింక్), *Voice call* (ఆడియో మాత్రమే, డేటా ఆదా). Share sheet: Copy, **WhatsApp**, **SMS**, phone **Share**, QR, మరియు *Send to a phone number* (contacts నుండి ఎంచుకోవచ్చు, dialer కూడా). ఇవి మీ phone యొక్క సొంత SMS/WhatsApp/dialer ని తెరుస్తాయి — app నుండి సాధారణ phone number కి call చేయదు (అది free కాదు).
- **🎉 Effects & stickers**: More → *Effects and stickers* (లేదా reaction bar లో ✨). 10 effects (confetti, hearts, fireworks…) శబ్దంతో, 10 కదిలే stickers. Settings లో effects/శబ్దం ఆఫ్ చేయవచ్చు; "reduce motion" ఉన్న ఫోన్లలో సాదాగా కనిపిస్తాయి.
- **🎨 Looks**: 6 colour themes; మీ video కి colour looks + frames (ఇతరులకు కూడా అలాగే కనిపిస్తుంది; ఇది display effect మాత్రమే, పంపే video మారదు).
- **🎤 Voice messages & 📎 files**: chat లో గరిష్టం 60 సెకన్ల voice message (వినేటప్పుడు deep / chipmunk / robot effects), photos/files (5 MB వరకు). అందరికీ లేదా private. 🔒 Files server **memory లో మాత్రమే** ఉంటాయి (meeting కి 30 MB / 60 files, గరిష్టం 6 గంటలు); meeting *End for everyone* చేస్తే వెంటనే తొలగిపోతాయి; server restart అయినా పోతాయి.
- **🤖 AI help (beta)**: message మీద *Explain*, లేదా *Explain what was just said*, *Summarize this meeting*. అడిగినప్పుడు మాత్రమే text మీ Cloudflare relay Worker కి వెళ్తుంది (pop-up చెబుతుంది). రోజువారీ limits: `ASSIST_DAILY_EXPLAIN` (200), `ASSIST_DAILY_SUMMARY` (30). `ASSIST=off` తో ఆపవచ్చు; `ASSIST_PROBE` (`off` = start-up check లేదు, `full` = ఒక చిన్న నిజమైన request).
- **👤 Accounts (optional)**: register / sign in, **recovery code** (పాస్‌వర్డ్ మర్చిపోతే ఇదే ఆధారం — save చేసుకోండి; email పంపదు), meeting history, tracked invitations, saved links, చిన్న admin view. Guests కి account అవసరం లేదు. Setup: `cloudflare/data-worker/` (D1 database `schema.sql` + Worker `worker.js`, binding `DB`, secret `DATA_KEY_SHA256` = data key యొక్క SHA-256; key `APP_SECRET` నుండి తయారవుతుంది), తర్వాత server లో `DATA_URL=https://…workers.dev`. `ACCOUNTS=off` తో ఆపవచ్చు. Admin కావాలంటే D1 లో ఆ user కి `is_admin = 1` పెట్టాలి.

## 📱 Android app (APK)

- Download: `https://YOUR-APP.onrender.com/talkworld.apk` (home page మరియు start screen లో button కూడా ఉంటుంది).
- Install: download అయిన file నొక్కండి → Android "unknown apps" అనుమతి అడుగుతుంది → మీ browser కి allow చేయండి → *Install*. Play Store లో లేని app కాబట్టి Play Protect హెచ్చరిక చూపవచ్చు.
- ఇది **Trusted Web Activity**: మీ live site నే Chrome లో full screen app లా చూపిస్తుంది. కాబట్టి phone లో **Chrome ఉండాలి**, internet కావాలి, site update చేస్తే app కూడా update అయినట్టే. Camera/mic అనుమతులు Chrome అడుగుతుంది. `/.well-known/assetlinks.json` సరిగా verify కాకపోతే పైన address bar కనిపిస్తుంది (app పని చేస్తుంది).
- మళ్లీ build: `KEYSTORE=… KEYSTORE_PASS_FILE=… android/build.sh` (packages: `aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 aidl`). Site address మారితే `android/AndroidManifest.xml`, `res/values/values.xml`, `LauncherActivity.java` లో host మార్చాలి.
- 🔑 **Keystore + password ని repo బయట భద్రంగా ఉంచండి.** అవి పోతే update install కాదు (పాత app uninstall చేయాలి) మరియు `public/assetlinks.json` లో fingerprint మార్చాలి.
- ⚠️ నేను APK ని build చేసి, signature/manifest తనిఖీ చేశాను; **నిజమైన Android phone లేదా emulator లో run చేసి చూడలేదు.**

### Demo file (server అవసరం లేదు)

`dist/talkworld-meet.html` — ఒక్క file. బ్రౌజర్ లో తెరిస్తే **ఒకే browser లోని tabs మధ్య** నిజమైన meeting నడుస్తుంది (ఇతర devices తో కాదు). ఇతరులతో మాట్లాడాలంటే server కావాలి. మార్చిన తర్వాత మళ్లీ build: `npm run build:standalone`.

## 🧪 5) Tests

```bash
npm test                      # 197 unit/API tests
npm run doctor                # setup check
npm run typecheck             # type-check the LiveKit client code

# Real-browser tests (need Chrome + Python Playwright; start the server first with MEDIA_MODE=direct PORT=3111 DATA_DIR=/tmp/twdata)
python3 test/e2e_server.py    # create/join/chat/groups/host controls
python3 test/e2e_more.py      # waiting room, breakouts, data saver, mobile layout
python3 test/e2e_extras.py    # chat save + recording (checks the video/audio file)
python3 test/e2e_i18n.py      # Telugu / Hindi / English
python3 test/e2e_record.py    # host + 2 guests: meeting record, downloads, recording policy, auto-save on end (uses DATA_DIR=/tmp/twdata)
python3 test/e2e_translate.py   # translation: starts its own mock translation service + server (port 3112), fake speech engine; consent, captions, chat, read-aloud, quota, off
python3 test/e2e_standalone.py dist/talkworld-meet.html   # the single-file demo
python3 test/e2e_assist.py    # AI explain / summary (own mock server)
python3 test/e2e_accounts.py  # accounts (own mock data service)
python3 test/e2e_express.py   # instant link, voice call, effects, stickers, looks, voice messages, files
```

## 🔒 6) Security notes

Passwords are hashed (scrypt); host actions need a secret host key; join tickets are signed; rate limits; strict Content-Security-Policy (no inline scripts); host can lock/remove/end. Set a long `APP_SECRET` in production. Meeting links are "anyone with the link can ask to join" — turn on the waiting room or a password for private meetings.

## 🛠️ 7) Troubleshooting

| సమస్య | పరిష్కారం |
|---|---|
| Phone లో "camera blocked" | `https://` address వాడండి; address bar లో 🔒 నొక్కి అనుమతించండి |
| కొందరికి video రావడం లేదు (direct mode) | TURN server పెట్టండి లేదా LiveKit mode వాడండి |
| "Cannot reach server" (Render) | Free plan sleep నుండి లేస్తోంది — 1 నిమిషం ఆగండి |
| LiveKit mode లో కనెక్ట్ కాదు | `npm run doctor` — key/URL ఏది తప్పో చెప్తుంది. Self-host అయితే `PUBLIC_LIVEKIT_URL` public `wss://` అయి ఉండాలి |
| Demo file లో ఇతరులు చేరరు | Demo ఒకే browser లో మాత్రమే. Server వాడండి |

### 📜 Server log లో ఏం కనిపిస్తుంది (Render → Logs)

ప్రతి line ఒక JSON. **Keys, tokens, owner email, IP, URL query, meeting ids, captions/chat మాటలు — ఏవీ log లో రావు.**

| `msg` | అర్థం |
|---|---|
| `startup` | Server start అయినప్పుడు ఒకసారి: version, port, media mode, translation provider, `appSecret` (`env` = Render లో set చేసింది, `file` = కాదు), `trustProxy`, `warnings` (ఏ setting సరిగా లేదో, plain words లో) |
| `translate_probe` | Start లో translation key పని చేస్తుందా: `ok`, `code`, కారణం `note` (ఉదా. `Cloudflare error 10000: Authentication error`). Key తప్పు అయితే ఇక్కడే కారణం కనిపిస్తుంది |
| `translate_probe_te` | (Cloudflare provider మాత్రమే) Start లో ఒక తెలుగు test అనువాదం: `ok:true` అంటే English→తెలుగు పనిచేసింది, `back:true` అంటే ఆ తెలుగు తిరిగి English గా కూడా వచ్చింది (తెలుగు→English కి వేరే model వాడతారు). `ok:false` + `code:unsupported` అంటే Cloudflare ని relay లేకుండా నేరుగా వాడుతున్నారు — ఆ model కి తెలుగు తెలియదు. అనువదించిన text log లో రాదు |
| `translate_provider_error` | Translation service సమస్య (key refused, limit, connect కాలేదు, HTTP 5xx). ఒకే సమస్య 10 నిమిషాలకు ఒకసారే రాస్తుంది |
| `request` | ప్రతి API call: method, route pattern, status, ms (health checks తప్ప) |

`note` లో ఉండేవి provider చెప్పిన కారణం మాత్రమే; అందులో key కనిపిస్తే `***` గా మారుతుంది. Status page లో కూడా అదే కనిపిస్తుంది: `/api/translate/status?probe=1`.

## 📤 8) GitHub కి upload

```bash
git init && git add . && git commit -m "TalkWorld AI"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```
(`.gitignore` లో `node_modules`, `data`, `.env` ఉన్నాయి — secrets push కావు.)

## 🚧 9) Not built yet (నిజాయితీగా)

- ❌ **మాట్లాడేవారి సొంత గొంతుతో voice-to-voice translation / dubbing.** ఇప్పుడున్నది *text* translation (captions + chat) + మీ device voice తో read-aloud. సహజమైన AI తెలుగు voice ఉచితంగా దొరకలేదు.
- ❌ Server లో cloud recording (Cloudflare R2 కి card కావాలి), payments
- ❌ సాధారణ phone numbers కి (SIM) calls — internet calls మాత్రమే
- ❌ Play Store లో publish (developer account కి ఒకసారి $25), iPhone app
- ⚠️ **LiveKit mode**: కోడ్ type-check అయింది, 18 client tests (fake LiveKit తో), server adapter 7 tests (mock API తో) పాస్. కానీ **నిజమైన LiveKit server తో end-to-end video test చేయలేదు** (నా sandbox నుండి సాధ్యం కాలేదు). మీ key తో `npm run doctor` + ఒక real call తో నిర్ధారించుకోండి.
- ✅ Render: `render.yaml` Blueprint తో free web service deploy అయింది, `/api/health`, `/api/config`, home page నిజంగా live లో ఓపెన్ అయ్యాయి. ⚠️ Free plan: 15 నిమిషాల తర్వాత sleep, restart అయితే meetings/records పోతాయి (disk erased). Dockerfile, docker-compose — test చేయలేదు.
- ⚠️ Real phones (iOS Safari, వివిధ Android) పై test చేయలేదు; desktop Chrome + mobile-size emulation మాత్రమే. Voice messages, video looks, contacts picker, Android app ని నిజమైన ఫోన్‌లో ప్రయత్నించండి.

© TalkWorld AI. Built to be free-first.
