# 🌍 TalkWorld AI — One World. Every Language. One Voice.

Free video meetings: meeting link + QR, camera/mic, screen share, chat, emojis, groups (breakout rooms), host controls, data saver, live captions, **Telugu / Hindi / English interface**, recording on your own device, and a **host-only meeting record (who joined, who chatted with whom)**.
Works on phones first, then tablet and desktop.

> 🌍 **Main feature (planned): AI Live Voice Translation** — live speech translation between languages. This is the next big step and is **not built yet** (see section 9).

> **Honest status (చదవండి):** ✅ చేసినవి నిజంగా పనిచేస్తాయి & test చేశాను. ❌ **AI voice translation, accounts, cloud recording, admin panel — ఇంకా build చేయలేదు** (README చివర "Not built yet" చూడండి).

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
- **Help me understand** 🙋: "Please repeat / speak slowly / explain simply…" అని ఒక్క tap తో చెప్పే signals (ఇది AI కాదు — chat message + emoji)
- **Live captions (beta)**: మీ బ్రౌజర్ speech service తో; ఇతరులకు text కనిపిస్తుంది (Chrome లో voice ని Google కి పంపవచ్చు)
- **🌐 Interface language**: English / తెలుగు / हिन्दी — homepage, start screen, meeting room, menus, chat, settings. (Interface మాత్రమే — ఇది *అనువాదం* కాదు; కొన్ని చిన్న సందేశాలు English లోనే ఉండవచ్చు.)
- **🔴 Recording (మీ device లో)**: More → *Record meeting*. Video grid + అందరి audio mix → `.webm` file మీ phone/computer లో save. ఇతరులకు chat లో "recording started" notice వెళ్తుంది. Server కి ఏమీ upload కాదు. గరిష్టం 45 నిమిషాలు. Recording Chrome లో మాత్రమే test చేశాను; browser సపోర్ట్ చేయకపోతే ఆ option menu లో కనిపించదు.
- **💾 Save chat** (.txt) / **Copy chat**
- **📒 Meeting record (host కి మాత్రమే)**: More → *Meeting record*. ఎవరు ఎప్పుడు join/leave అయ్యారు, public chat, మరియు **ఎవరు ఎవరికి private message పంపారు** (ఎన్ని, ఎప్పుడు) — server లో save అవుతుంది; host *Save as text* / *Save as spreadsheet (.csv, Excel/Sheets లో Telugu సరిగ్గా వస్తుంది)* గా download చేసుకోవచ్చు. Meeting **End for everyone** చేసినప్పుడు record host device లో auto-save అవుతుంది.
  - 🔒 **Private message లోని అక్షరాలు ఎప్పుడూ save కావు** — ఎవరు→ఎవరికి, ఎంత పొడవు అనేది మాత్రమే. (ఇది ఉద్దేశపూర్వక నిర్ణయం: ఇతరుల private మాటలు రహస్యంగా చదవడం సరైనది కాదు.)
  - 📣 అందరికీ తెలుస్తుంది: join చేసే ముందు, chat లో, మరియు host record ఆన్/ఆఫ్ చేసినప్పుడు. Host *Keep the meeting record* ఆఫ్ చేయవచ్చు.
  - 🔴 **Video recording**: default గా host మాత్రమే. Host *Let guests record video on their own device* ఆన్ చేస్తే అతిథులు కూడా (వారి device లో). Host ఆఫ్ చేస్తే వారి recording ఆగి save అవుతుంది. Video server లో store కాదు.
  - ⚠️ పరిమితులు: record "best-effort" — ప్రతి వ్యక్తి తన actions ని server కి report చేస్తాడు (పేరు signed session నుండి వస్తుంది, కాబట్టి వేరే వారి పేరుతో రాయలేరు, కానీ internet పోతే/browser crash అయితే *left* సమయం రాకపోవచ్చు). Server లో record గరిష్టం 48 గంటలు (meeting end చేస్తే 1 గంట) ఉంటుంది — అందుకే download చేసుకోండి. ఒక meeting కి 3000 events వరకు. అతిథి తన screen ని వేరే app తో record చేయకుండా టెక్నికల్ గా ఆపలేం.
- **Keyboard**: `M` mic, `V` camera, `S` share, `H` hand, `E` reactions, `C` chat, `P` people, `I` invite, `F` full screen, `?` help

### Demo file (server అవసరం లేదు)

`dist/talkworld-meet.html` — ఒక్క file. బ్రౌజర్ లో తెరిస్తే **ఒకే browser లోని tabs మధ్య** నిజమైన meeting నడుస్తుంది (ఇతర devices తో కాదు). ఇతరులతో మాట్లాడాలంటే server కావాలి. మార్చిన తర్వాత మళ్లీ build: `npm run build:standalone`.

## 🧪 5) Tests

```bash
npm test                      # 84 tests: API 20, WebSocket hub 13, LiveKit adapter 7, LiveKit client 18, language table 6, meeting record 14, record report 6
npm run doctor                # setup check
npm run typecheck             # type-check the LiveKit client code

# Real-browser tests (need Chrome + Python Playwright; start the server first with MEDIA_MODE=direct PORT=3111 DATA_DIR=/tmp/twdata)
python3 test/e2e_server.py    # create/join/chat/groups/host controls
python3 test/e2e_more.py      # waiting room, breakouts, data saver, mobile layout
python3 test/e2e_extras.py    # chat save + recording (checks the video/audio file)
python3 test/e2e_i18n.py      # Telugu / Hindi / English
python3 test/e2e_record.py    # host + 2 guests: meeting record, downloads, recording policy, auto-save on end (uses DATA_DIR=/tmp/twdata)
python3 test/e2e_standalone.py dist/talkworld-meet.html   # the single-file demo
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

## 📤 8) GitHub కి upload

```bash
git init && git add . && git commit -m "TalkWorld AI"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```
(`.gitignore` లో `node_modules`, `data`, `.env` ఉన్నాయి — secrets push కావు.)

## 🚧 9) Not built yet (నిజాయితీగా)

- ❌ **AI voice translation / dubbing / speech-to-speech** (మీ master prompt లో ఉన్న ముఖ్య ఫీచర్) — తదుపరి దశ. ఇప్పుడున్న captions & "Help me understand" అనువాదం కాదు.
- ❌ Accounts / login, invitation tracking, history
- ❌ Cloud recording, file sharing, admin panel, payments
- ⚠️ **LiveKit mode**: కోడ్ type-check అయింది, 18 client tests (fake LiveKit తో), server adapter 7 tests (mock API తో) పాస్. కానీ **నిజమైన LiveKit server తో end-to-end video test చేయలేదు** (నా sandbox నుండి సాధ్యం కాలేదు). మీ key తో `npm run doctor` + ఒక real call తో నిర్ధారించుకోండి.
- ⚠️ Render blueprint, Dockerfile, docker-compose — test చేయలేదు (పైన చూడండి).
- ⚠️ Real phones (iOS Safari, వివిధ Android) పై test చేయలేదు; desktop Chrome + mobile-size emulation మాత్రమే.

© TalkWorld AI. Built to be free-first.
