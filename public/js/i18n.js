/* TalkWorld AI - interface language (English / తెలుగు / हिन्दी).
 *
 * How it works: the app is written in English. This file translates what is shown on screen
 * by matching the exact English text against the table below (a MutationObserver keeps new
 * screens translated too). Names, chat messages and anything typed by people are never touched.
 * Anything without a translation simply stays in English - nothing breaks.
 *
 * This translates the INTERFACE only. Translating what people say is a separate feature (translate.js, server-side).
 */
(function (global) {
  'use strict';
  const TW = (global.TW = global.TW || {});
  const safe = (fn, def) => { try { return fn(); } catch { return def; } };

  const LANGS = [['en', 'English'], ['te', 'తెలుగు'], ['hi', 'हिन्दी']];
  const KEY = 'tw.ui.lang';

  /* rows: [English, Telugu, Hindi]  - the English must match the on-screen text (without emoji/ending punctuation) */
  const ROWS = [
    /* ---- first screen ---- */
    ['Start a meeting', 'మీటింగ్ ప్రారంభించండి', 'मीटिंग शुरू करें'],
    ['Join a meeting', 'మీటింగ్‌లో చేరండి', 'मीटिंग में शामिल हों'],
    ['Join with a link or code', 'లింక్ లేదా కోడ్‌తో చేరండి', 'लिंक या कोड से शामिल हों'],
    ['Your name', 'మీ పేరు', 'आपका नाम'],
    ['Options', 'ఎంపికలు', 'विकल्प'],
    ['Meeting name (optional)', 'మీటింగ్ పేరు (ఐచ్ఛికం)', 'मीटिंग का नाम (वैकल्पिक)'],
    ['Password (optional)', 'పాస్‌వర్డ్ (ఐచ్ఛికం)', 'पासवर्ड (वैकल्पिक)'],
    ['Password', 'పాస్‌వర్డ్', 'पासवर्ड'],
    ['Meeting password', 'మీటింగ్ పాస్‌వర్డ్', 'मीटिंग पासवर्ड'],
    ['Schedule for later', 'తర్వాత కోసం షెడ్యూల్ చేయండి', 'बाद के लिए शेड्यूल करें'],
    ['Meeting time', 'మీటింగ్ సమయం', 'मीटिंग का समय'],
    ['Get a link in one tap and share it', 'ఒక్క ట్యాప్‌తో లింక్ పొంది షేర్ చేయండి', 'एक टैप में लिंक पाएँ और शेयर करें'],
    ['Have a link or a code? Paste it here', 'లింక్ లేదా కోడ్ ఉందా? ఇక్కడ పేస్ట్ చేయండి', 'लिंक या कोड है? यहाँ पेस्ट करें'],
    ['Link or code', 'లింక్ లేదా కోడ్', 'लिंक या कोड'],
    ['Paste link or code (TW-ABC123)', 'లింక్ లేదా కోడ్ పేస్ట్ చేయండి (TW-ABC123)', 'लिंक या कोड पेस्ट करें (TW-ABC123)'],
    ['Continue', 'కొనసాగించండి', 'आगे बढ़ें'],
    ['Free video meetings with chat, emojis, groups and screen sharing', 'చాట్, ఎమోజీలు, గ్రూపులు, స్క్రీన్ షేరింగ్‌తో ఉచిత వీడియో మీటింగ్‌లు', 'चैट, इमोजी, ग्रुप और स्क्रीन शेयरिंग के साथ मुफ़्त वीडियो मीटिंग'],
    ['Demo mode (same browser)', 'డెమో మోడ్ (ఇదే బ్రౌజర్)', 'डेमो मोड (यही ब्राउज़र)'],
    ['Loading TalkWorld AI', 'TalkWorld AI లోడ్ అవుతోంది', 'TalkWorld AI लोड हो रहा है'],
    ['Back', 'వెనక్కి', 'वापस'],
    ['Please enter your name first', 'ముందు మీ పేరు నమోదు చేయండి', 'पहले अपना नाम दर्ज करें'],
    ['Please enter your name', 'దయచేసి మీ పేరు నమోదు చేయండి', 'कृपया अपना नाम दर्ज करें'],
    ['That does not look like a meeting link or code', 'ఇది మీటింగ్ లింక్ లేదా కోడ్‌లా లేదు', 'यह मीटिंग लिंक या कोड जैसा नहीं लगता'],
    ['Camera and microphone start only when you allow them', 'మీరు అనుమతిస్తేనే కెమెరా, మైక్రోఫోన్ ప్రారంభమవుతాయి', 'कैमरा और माइक्रोफ़ोन तभी शुरू होते हैं जब आप अनुमति दें'],
    ['Voice-to-voice translation and AI explanations are not part of this version yet — what you see here is real, working video, chat, groups and text translation (beta)', 'వాయిస్-టు-వాయిస్ అనువాదం, AI వివరణలు ఈ వెర్షన్‌లో ఇంకా లేవు — ఇక్కడ కనిపించేవి నిజంగా పనిచేసే వీడియో, చాట్, గ్రూపులు, టెక్స్ట్ అనువాదం (బీటా)', 'वॉइस-टू-वॉइस अनुवाद और AI व्याख्या अभी इस संस्करण में नहीं हैं — यहाँ जो दिखता है वह असली, काम करने वाला वीडियो, चैट, ग्रुप और टेक्स्ट अनुवाद (बीटा) है'],

    /* ---- looking up / joining ---- */
    ['Looking for your meeting', 'మీ మీటింగ్ కోసం వెతుకుతున్నాం', 'आपकी मीटिंग खोज रहे हैं'],
    ['Meeting not found', 'మీటింగ్ దొరకలేదు', 'मीटिंग नहीं मिली'],
    ['Check the link or ask the host for a new one', 'లింక్ చూడండి లేదా హోస్ట్‌ను కొత్తది అడగండి', 'लिंक जाँचें या होस्ट से नया माँगें'],
    ['This meeting has ended', 'ఈ మీటింగ్ ముగిసింది', 'यह मीटिंग समाप्त हो गई है'],
    ['Ask the host for a new link', 'కొత్త లింక్ కోసం హోస్ట్‌ను అడగండి', 'नए लिंक के लिए होस्ट से पूछें'],
    ['Start my own meeting', 'నా సొంత మీటింగ్ ప్రారంభించు', 'अपनी मीटिंग शुरू करें'],
    ['Join now', 'ఇప్పుడే చేరండి', 'अभी शामिल हों'],
    ['This meeting needs a password', 'ఈ మీటింగ్‌కు పాస్‌వర్డ్ కావాలి', 'इस मीटिंग के लिए पासवर्ड चाहिए'],
    ['Joining', 'చేరుతున్నారు', 'शामिल हो रहे हैं'],
    ['Waiting room', 'వెయిటింగ్ రూమ్', 'वेटिंग रूम'],
    ['The host will let you in soon', 'హోస్ట్ మిమ్మల్ని త్వరలో లోపలికి తీసుకుంటారు', 'होस्ट जल्द ही आपको अंदर लेंगे'],
    ['Waiting for the host', 'హోస్ట్ కోసం వేచి ఉన్నారు', 'होस्ट का इंतज़ार है'],
    ['The host did not let you in', 'హోస్ట్ మిమ్మల్ని లోపలికి రానివ్వలేదు', 'होस्ट ने आपको अंदर नहीं आने दिया'],
    ['Could not join', 'చేరలేకపోయారు', 'शामिल नहीं हो सके'],
    ['You were removed', 'మిమ్మల్ని తొలగించారు', 'आपको हटा दिया गया'],
    ['Meeting ended', 'మీటింగ్ ముగిసింది', 'मीटिंग समाप्त'],
    ['You left the meeting', 'మీరు మీటింగ్ నుండి వెళ్లిపోయారు', 'आपने मीटिंग छोड़ दी'],
    ['Joined elsewhere', 'వేరే చోట చేరారు', 'कहीं और शामिल हो गए'],
    ['Meeting is full', 'మీటింగ్ నిండిపోయింది', 'मीटिंग भर चुकी है'],
    ['Session expired', 'సెషన్ ముగిసింది', 'सत्र समाप्त हो गया'],
    ['Could not connect', 'కనెక్ట్ కాలేకపోయింది', 'कनेक्ट नहीं हो सका'],
    ['Not allowed', 'అనుమతి లేదు', 'अनुमति नहीं है'],
    ['Meeting over', 'మీటింగ్ అయిపోయింది', 'मीटिंग खत्म'],
    ['Start a new meeting', 'కొత్త మీటింగ్ ప్రారంభించండి', 'नई मीटिंग शुरू करें'],
    ['Something is not right', 'ఏదో సరిగా లేదు', 'कुछ ठीक नहीं है'],
    ['Try again', 'మళ్లీ ప్రయత్నించండి', 'फिर से कोशिश करें'],
    ['Open the demo in a browser tab', 'డెమోను బ్రౌజర్ ట్యాబ్‌లో తెరవండి', 'डेमो को ब्राउज़र टैब में खोलें'],
    ['Cannot reach the TalkWorld server', 'TalkWorld సర్వర్‌ను చేరుకోలేకపోతున్నాం', 'TalkWorld सर्वर तक नहीं पहुँच पा रहे'],
    ['The app could not start', 'యాప్ ప్రారంభం కాలేదు', 'ऐप शुरू नहीं हो सका'],
    ['That password is not correct', 'ఆ పాస్‌వర్డ్ సరైనది కాదు', 'वह पासवर्ड सही नहीं है'],
    ['The host has locked this meeting', 'హోస్ట్ ఈ మీటింగ్‌ను లాక్ చేశారు', 'होस्ट ने यह मीटिंग लॉक कर दी है'],
    ['The host removed you from this meeting', 'హోస్ట్ మిమ్మల్ని ఈ మీటింగ్ నుండి తొలగించారు', 'होस्ट ने आपको इस मीटिंग से हटा दिया'],
    ['The host ended this meeting', 'హోస్ట్ ఈ మీటింగ్‌ను ముగించారు', 'होस्ट ने यह मीटिंग समाप्त कर दी'],
    ['You can join again with the same link', 'అదే లింక్‌తో మళ్లీ చేరవచ్చు', 'उसी लिंक से फिर शामिल हो सकते हैं'],
    ['This meeting is full', 'ఈ మీటింగ్ నిండిపోయింది', 'यह मीटिंग भर चुकी है'],
    ['The connection to the meeting was lost', 'మీటింగ్‌తో కనెక్షన్ తెగిపోయింది', 'मीटिंग से कनेक्शन टूट गया'],
    ['Connection lost', 'కనెక్షన్ తెగిపోయింది', 'कनेक्शन टूट गया'],
    ['Reconnect', 'మళ్లీ కనెక్ట్ అవ్వండి', 'फिर से कनेक्ट करें'],
    ['Reconnecting', 'మళ్లీ కనెక్ట్ అవుతోంది', 'फिर से कनेक्ट हो रहा है'],
    ['Back online', 'మళ్లీ ఆన్‌లైన్‌లో ఉన్నారు', 'फिर से ऑनलाइन'],
    ['Tap to turn on sound', 'శబ్దం ఆన్ చేయడానికి నొక్కండి', 'आवाज़ चालू करने के लिए टैप करें'],
    ['Could not reconnect', 'మళ్లీ కనెక్ట్ కాలేకపోయింది', 'फिर से कनेक्ट नहीं हो सका'],

    /* ---- before you join ---- */
    ['Turn on camera & mic', 'కెమెరా & మైక్ ఆన్ చేయండి', 'कैमरा और माइक चालू करें'],
    ['Start as host', 'హోస్ట్‌గా ప్రారంభించండి', 'होस्ट के रूप में शुरू करें'],
    ['Not the host? Join as a guest', 'మీరు హోస్ట్ కాదా? అతిథిగా చేరండి', 'होस्ट नहीं हैं? मेहमान के रूप में शामिल हों'],
    ['You are the host of this meeting (on this browser)', 'ఈ బ్రౌజర్‌లో మీరే ఈ మీటింగ్ హోస్ట్', 'इस ब्राउज़र में आप ही इस मीटिंग के होस्ट हैं'],
    ['About this meeting', 'ఈ మీటింగ్ గురించి', 'इस मीटिंग के बारे में'],
    ['Meeting link or code', 'మీటింగ్ లింక్ లేదా కోడ్', 'मीटिंग लिंक या कोड'],
    ['Lock meeting (no new people)', 'మీటింగ్ లాక్ చేయండి (కొత్తవారు రాకూడదు)', 'मीटिंग लॉक करें (नए लोग नहीं आ सकेंगे)'],
    ['Waiting room (I admit everyone)', 'వెయిటింగ్ రూమ్ (అందరినీ నేనే అనుమతిస్తాను)', 'वेटिंग रूम (सबको मैं अनुमति दूँगा)'],
    ['Waiting room (I admit people)', 'వెయిటింగ్ రూమ్ (నేనే అనుమతిస్తాను)', 'वेटिंग रूम (मैं लोगों को अनुमति दूँगा)'],

    /* ---- control bar ---- */
    ['Mic', 'మైక్', 'माइक'], ['Camera', 'కెమెరా', 'कैमरा'], ['Share', 'షేర్', 'शेयर'], ['React', 'స్పందన', 'रिएक्ट'],
    ['Hand', 'చేయి', 'हाथ'], ['Chat', 'చాట్', 'चैट'], ['People', 'వ్యక్తులు', 'लोग'], ['More', 'మరిన్ని', 'और'], ['Leave', 'నిష్క్రమణ', 'छोड़ें'],
    ['Microphone (M)', 'మైక్రోఫోన్ (M)', 'माइक्रोफ़ोन (M)'], ['Camera (V)', 'కెమెరా (V)', 'कैमरा (V)'],
    ['Share screen (S)', 'స్క్రీన్ షేర్ (S)', 'स्क्रीन शेयर (S)'], ['Reactions (E)', 'స్పందనలు (E)', 'रिएक्शन (E)'],
    ['Raise hand (H)', 'చేయి ఎత్తండి (H)', 'हाथ उठाएँ (H)'], ['Chat (C)', 'చాట్ (C)', 'चैट (C)'], ['People (P)', 'వ్యక్తులు (P)', 'लोग (P)'],
    ['More options', 'మరిన్ని ఎంపికలు', 'और विकल्प'], ['Leave meeting', 'మీటింగ్ నుండి వెళ్లండి', 'मीटिंग छोड़ें'],
    ['Invite people (I)', 'వారిని ఆహ్వానించండి (I)', 'लोगों को आमंत्रित करें (I)'], ['Switch layout', 'లేఅవుట్ మార్చండి', 'लेआउट बदलें'],
    ['Full screen (F)', 'ఫుల్ స్క్రీన్ (F)', 'फ़ुल स्क्रीन (F)'], ['Meeting controls', 'మీటింగ్ నియంత్రణలు', 'मीटिंग नियंत्रण'],
    ['Raise hand', 'చేయి ఎత్తండి', 'हाथ उठाएँ'], ['Share screen', 'స్క్రీన్ షేర్', 'स्क्रीन शेयर करें'], ['Full screen', 'ఫుల్ స్క్రీన్', 'फ़ुल स्क्रीन'],
    ['Reactions', 'స్పందనలు', 'रिएक्शन'], ['Connection quality', 'కనెక్షన్ నాణ్యత', 'कनेक्शन गुणवत्ता'], ['Good', 'బాగుంది', 'अच्छा'],
    ['Pin to main view', 'ప్రధాన వీక్షణకు పిన్ చేయండి', 'मुख्य व्यू में पिन करें'], ['Message privately', 'ప్రైవేట్‌గా సందేశం పంపండి', 'निजी संदेश भेजें'],
    ['Remove from meeting', 'మీటింగ్ నుండి తొలగించండి', 'मीटिंग से हटाएँ'], ['Mirror: off', 'అద్దం: ఆఫ్', 'मिरर: बंद'],
    ['You are sharing your screen', 'మీరు మీ స్క్రీన్ షేర్ చేస్తున్నారు', 'आप अपनी स्क्रीन शेयर कर रहे हैं'], ['Your screen', 'మీ స్క్రీన్', 'आपकी स्क्रीन'],
    ['Hand raised', 'చేయి ఎత్తారు', 'हाथ उठाया'], ['Hand lowered', 'చేయి దించారు', 'हाथ नीचे किया'],
    ['The host muted you. You can unmute yourself', 'హోస్ట్ మిమ్మల్ని మ్యూట్ చేశారు. మీరే అన్‌మ్యూట్ చేసుకోవచ్చు', 'होस्ट ने आपको म्यूट किया। आप खुद अनम्यूट कर सकते हैं'],
    ['Audio-only is on. Turn it off in ⋯ More → Data saver', 'ఆడియో-మాత్రమే ఆన్‌లో ఉంది. ⋯ మరిన్ని → డేటా సేవర్‌లో ఆఫ్ చేయండి', 'सिर्फ़ ऑडियो चालू है। ⋯ और → डेटा सेवर में बंद करें'],
    ['Full screen is not available here', 'ఇక్కడ ఫుల్ స్క్రీన్ అందుబాటులో లేదు', 'यहाँ फ़ुल स्क्रीन उपलब्ध नहीं है'],
    ['Captions need microphone permission', 'క్యాప్షన్లకు మైక్రోఫోన్ అనుమతి కావాలి', 'कैप्शन के लिए माइक्रोफ़ोन की अनुमति चाहिए'],
    ['Captions turn on when your mic is on', 'మీ మైక్ ఆన్‌లో ఉన్నప్పుడు క్యాప్షన్లు ఆన్ అవుతాయి', 'आपका माइक चालू होने पर कैप्शन चालू होंगे'],

    /* ---- meeting record (host) ---- */
    ['Meeting record', 'మీటింగ్ రికార్డ్', 'मीटिंग रिकॉर्ड'],
    ['The host keeps a record of who joins and leaves, the public chat, and who sends private messages to whom. Private message text is never saved',
      'ఎవరు చేరుతున్నారు, ఎవరు వెళ్తున్నారు, పబ్లిక్ చాట్, ఎవరు ఎవరికి ప్రైవేట్ మెసేజ్ పంపుతున్నారు అనేది హోస్ట్ రికార్డ్ చేస్తారు. ప్రైవేట్ మెసేజ్‌ల అక్షరాలు ఎప్పుడూ సేవ్ కావు',
      'कौन जुड़ा और कौन गया, सार्वजनिक चैट, और कौन किसे निजी संदेश भेज रहा है — होस्ट इसका रिकॉर्ड रखते हैं। निजी संदेश का टेक्स्ट कभी सेव नहीं होता'],
    ['A record is kept for you, the host: who joins and leaves, the public chat, and who sends private messages to whom. Private message text is never saved. Everyone is told this',
      'మీ కోసం (హోస్ట్) రికార్డ్ ఉంచబడుతుంది: ఎవరు చేరుతున్నారు/వెళ్తున్నారు, పబ్లిక్ చాట్, ఎవరు ఎవరికి ప్రైవేట్ మెసేజ్ పంపారు. ప్రైవేట్ మెసేజ్ అక్షరాలు ఎప్పుడూ సేవ్ కావు. ఇది అందరికీ తెలియజేయబడుతుంది',
      'आपके (होस्ट) लिए रिकॉर्ड रखा जाता है: कौन जुड़ा/गया, सार्वजनिक चैट, और कौन किसे निजी संदेश भेजता है। निजी संदेश का टेक्स्ट कभी सेव नहीं होता। यह सभी को बताया जाता है'],
    ['Only you (the host) can see this. Everyone is told that a record is kept. Private message text is never saved - only who wrote to whom, when, and how long',
      'ఇది మీకు (హోస్ట్) మాత్రమే కనిపిస్తుంది. రికార్డ్ ఉంచుతున్నట్లు అందరికీ తెలియజేయబడుతుంది. ప్రైవేట్ మెసేజ్ అక్షరాలు సేవ్ కావు - ఎవరు ఎవరికి, ఎప్పుడు, ఎంత పొడవు అనేది మాత్రమే',
      'यह सिर्फ़ आपको (होस्ट) दिखता है। सभी को बताया जाता है कि रिकॉर्ड रखा जा रहा है। निजी संदेश का टेक्स्ट सेव नहीं होता - सिर्फ़ किसने किसे, कब और कितना लंबा लिखा'],
    ['Keep the meeting record', 'మీటింగ్ రికార్డ్ ఉంచండి', 'मीटिंग रिकॉर्ड रखें'],
    ['Let guests record video on their own device', 'అతిథులు తమ పరికరంలో వీడియో రికార్డ్ చేయడానికి అనుమతించండి', 'मेहमानों को अपने डिवाइस पर वीडियो रिकॉर्ड करने दें'],
    ['Save as text', 'టెక్స్ట్‌గా సేవ్ చేయండి', 'टेक्स्ट के रूप में सेव करें'],
    ['Save as spreadsheet', 'స్ప్రెడ్‌షీట్‌గా సేవ్ చేయండి', 'स्प्रेडशीट के रूप में सेव करें'],
    ['Refresh', 'రీఫ్రెష్', 'रीफ़्रेश'],
    ['Who chatted privately with whom', 'ఎవరు ఎవరితో ప్రైవేట్‌గా చాట్ చేశారు', 'किसने किससे निजी चैट की'],
    ['Latest', 'ఇటీవలివి', 'ताज़ा'],
    ['No private messages yet', 'ఇంకా ప్రైవేట్ మెసేజ్‌లు లేవు', 'अभी कोई निजी संदेश नहीं'],
    ['Nobody yet', 'ఇంకా ఎవరూ లేరు', 'अभी कोई नहीं'],
    ['Nothing yet', 'ఇంకా ఏమీ లేదు', 'अभी कुछ नहीं'],
    ['The host keeps a record of who writes to whom. Private message text is never saved', 'ఎవరు ఎవరికి రాస్తున్నారో హోస్ట్ రికార్డ్ చేస్తారు. ప్రైవేట్ మెసేజ్ అక్షరాలు ఎప్పుడూ సేవ్ కావు', 'कौन किसे लिख रहा है, इसका रिकॉर्ड होस्ट रखते हैं। निजी संदेश का टेक्स्ट कभी सेव नहीं होता'],
    ['Meeting record on', 'మీటింగ్ రికార్డ్ ఆన్', 'मीटिंग रिकॉर्ड चालू'],
    ['Meeting record off', 'మీటింగ్ రికార్డ్ ఆఫ్', 'मीटिंग रिकॉर्ड बंद'],
    ['Guests may record', 'అతిథులు రికార్డ్ చేయవచ్చు', 'मेहमान रिकॉर्ड कर सकते हैं'],
    ['Only you can record', 'మీరు మాత్రమే రికార్డ్ చేయగలరు', 'सिर्फ़ आप रिकॉर्ड कर सकते हैं'],
    ['The record is empty so far', 'రికార్డ్ ఇప్పటివరకు ఖాళీగా ఉంది', 'रिकॉर्ड अभी तक खाली है'],
    ['Meeting record saved to your device', 'మీటింగ్ రికార్డ్ మీ పరికరంలో సేవ్ అయింది', 'मीटिंग रिकॉर्ड आपके डिवाइस पर सेव हो गया'],
    ['Could not load the meeting record', 'మీటింగ్ రికార్డ్ లోడ్ కాలేదు', 'मीटिंग रिकॉर्ड लोड नहीं हो सका'],
    ['Downloads are blocked here - record copied instead', 'ఇక్కడ డౌన్‌లోడ్‌లు నిరోధించబడ్డాయి - బదులుగా రికార్డ్ కాపీ చేయబడింది', 'यहाँ डाउनलोड बंद हैं - इसके बजाय रिकॉर्ड कॉपी किया गया'],
    ['Could not save the record here', 'ఇక్కడ రికార్డ్ సేవ్ చేయలేకపోయాం', 'यहाँ रिकॉर्ड सेव नहीं हो सका'],
    ['The host has not allowed guests to record this meeting', 'ఈ మీటింగ్‌ను రికార్డ్ చేయడానికి హోస్ట్ అతిథులను అనుమతించలేదు', 'होस्ट ने मेहमानों को इस मीटिंग की रिकॉर्डिंग की अनुमति नहीं दी है'],
    ['The host turned the meeting record on', 'హోస్ట్ మీటింగ్ రికార్డ్ ఆన్ చేశారు', 'होस्ट ने मीटिंग रिकॉर्ड चालू किया'],
    ['The host turned the meeting record off. Nothing more is being noted', 'హోస్ట్ మీటింగ్ రికార్డ్ ఆఫ్ చేశారు. ఇకపై ఏమీ నమోదు కావు', 'होस्ट ने मीटिंग रिकॉर्ड बंद किया। अब कुछ दर्ज नहीं होगा'],
    ['The host allows everyone to record on their own device', 'ప్రతి ఒక్కరూ తమ పరికరంలో రికార్డ్ చేయడానికి హోస్ట్ అనుమతించారు', 'होस्ट ने सभी को अपने डिवाइस पर रिकॉर्ड करने की अनुमति दी है'],
    ['Only the host can record this meeting now', 'ఇప్పుడు ఈ మీటింగ్‌ను హోస్ట్ మాత్రమే రికార్డ్ చేయగలరు', 'अब इस मीटिंग को सिर्फ़ होस्ट रिकॉर्ड कर सकते हैं'],
    ['The host switched off recording for guests. Your recording was saved', 'అతిథులకు రికార్డింగ్‌ను హోస్ట్ ఆపేశారు. మీ రికార్డింగ్ సేవ్ అయింది', 'होस्ट ने मेहमानों के लिए रिकॉर्डिंग बंद कर दी। आपकी रिकॉर्डिंग सेव हो गई'],

    ['joined', 'చేరారు', 'जुड़े'], ['left', 'వెళ్లిపోయారు', 'गए'], ['here now', 'ఇప్పుడు ఇక్కడే ఉన్నారు', 'अभी यहीं हैं'],
    ['wrote', 'రాశారు', 'लिखा'], ['wrote privately to', 'ప్రైవేట్ మెసేజ్ పంపారు →', 'निजी संदेश भेजा →'], ['moved to', 'కి మార్చబడ్డారు', 'में भेजा गया'],
    ['The host ended the meeting for everyone', 'హోస్ట్ అందరికీ మీటింగ్ ముగించారు', 'होस्ट ने सभी के लिए मीटिंग खत्म की'],
    ['Everyone was brought back to the main room', 'అందరినీ ప్రధాన గదికి తిరిగి తీసుకువచ్చారు', 'सभी को मुख्य कमरे में वापस लाया गया'],

    /* ---- live translation ---- */
    ['Translation: on', 'అనువాదం: ఆన్', 'अनुवाद: चालू'], ['Translate for me (beta)', 'నా కోసం అనువదించు (బీటా)', 'मेरे लिए अनुवाद करें (बीटा)'],
    ['Turn on translation', 'అనువాదం ఆన్ చేయాలా', 'अनुवाद चालू करें'],
    ['TalkWorld will translate other people’s live captions, and chat messages you tap Translate on, into your language', 'ఇతరుల లైవ్ క్యాప్షన్లను, మీరు అనువదించు నొక్కిన చాట్ సందేశాలను TalkWorld మీ భాషలోకి అనువదిస్తుంది', 'TalkWorld दूसरों के लाइव कैप्शन और आपके द्वारा अनुवाद दबाए गए चैट संदेशों को आपकी भाषा में अनुवाद करेगा'],
    ['Only text is sent to the translation service, through this TalkWorld server. Your voice and video are never sent to it', 'అనువాద సేవకు టెక్స్ట్ మాత్రమే ఈ TalkWorld సర్వర్ ద్వారా పంపబడుతుంది. మీ గొంతు, వీడియో దానికి ఎప్పటికీ పంపబడవు', 'अनुवाद सेवा को सिर्फ़ टेक्स्ट इस TalkWorld सर्वर के ज़रिए भेजा जाता है। आपकी आवाज़ और वीडियो उसे कभी नहीं भेजे जाते'],
    ['Your own captions use your browser’s speech service, which may send your voice to its provider', 'మీ స్వంత క్యాప్షన్లు మీ బ్రౌజర్ స్పీచ్ సేవను వాడతాయి; అది మీ గొంతును దాని ప్రొవైడర్‌కు పంపవచ్చు', 'आपके अपने कैप्शन आपके ब्राउज़र की स्पीच सेवा का उपयोग करते हैं, जो आपकी आवाज़ उसके प्रदाता को भेज सकती है'],
    ['Translation service', 'అనువాద సేవ', 'अनुवाद सेवा'],
    ['Translations can be wrong. For important things, ask the person again', 'అనువాదాలు తప్పు కావచ్చు. ముఖ్యమైన విషయాలకు ఆ వ్యక్తిని మళ్లీ అడగండి', 'अनुवाद गलत हो सकते हैं। ज़रूरी बातों के लिए व्यक्ति से दोबारा पूछें'],
    ['Not now', 'ఇప్పుడు కాదు', 'अभी नहीं'], ['Turn on', 'ఆన్ చేయండి', 'चालू करें'],
    ['Translation is on', 'అనువాదం ఆన్‌లో ఉంది', 'अनुवाद चालू है'], ['Translation is off', 'అనువాదం ఆఫ్‌లో ఉంది', 'अनुवाद बंद है'],
    ['Translation is not available here', 'ఇక్కడ అనువాదం అందుబాటులో లేదు', 'यहाँ अनुवाद उपलब्ध नहीं है'],
    ['This browser cannot caption your own voice (try Chrome). You can still read translations of others', 'ఈ బ్రౌజర్ మీ గొంతుకు క్యాప్షన్లు ఇవ్వలేదు (Chrome ప్రయత్నించండి). ఇతరుల అనువాదాలను మీరు ఇప్పటికీ చదవవచ్చు', 'यह ब्राउज़र आपकी आवाज़ के कैप्शन नहीं बना सकता (Chrome आज़माएँ)। आप दूसरों के अनुवाद अब भी पढ़ सकते हैं'],
    ['Today’s free translation limit is used up. It resets later', 'ఈ రోజు ఉచిత అనువాద పరిమితి అయిపోయింది. తర్వాత రీసెట్ అవుతుంది', 'आज की मुफ़्त अनुवाद सीमा खत्म हो गई है। यह बाद में रीसेट होगी'],
    ['Too many translations at once. Please wait a moment', 'ఒకేసారి చాలా అనువాదాలు. కొంచెం ఆగండి', 'एक साथ बहुत सारे अनुवाद। कृपया थोड़ा रुकें'],
    ['This language pair is not supported', 'ఈ భాషల జంటకు మద్దతు లేదు', 'यह भाषा जोड़ी समर्थित नहीं है'],
    ['Translation is switched off on this server', 'ఈ సర్వర్‌లో అనువాదం ఆఫ్ చేయబడింది', 'इस सर्वर पर अनुवाद बंद है'],
    ['Your session expired. Please join again', 'మీ సెషన్ ముగిసింది. దయచేసి మళ్లీ చేరండి', 'आपका सेशन खत्म हो गया। कृपया फिर से शामिल हों'],
    ['Translation is not answering right now. Please try again', 'అనువాదం ప్రస్తుతం స్పందించడం లేదు. మళ్లీ ప్రయత్నించండి', 'अनुवाद अभी जवाब नहीं दे रहा। कृपया फिर कोशिश करें'],
    ['That message is already in your language', 'ఆ సందేశం ఇప్పటికే మీ భాషలో ఉంది', 'वह संदेश पहले से आपकी भाषा में है'],
    ['No voice for your language on this device. You can add one in your device’s speech settings', 'ఈ పరికరంలో మీ భాషకు వాయిస్ లేదు. మీ పరికర స్పీచ్ సెట్టింగ్స్‌లో ఒకటి జోడించవచ్చు', 'इस डिवाइस पर आपकी भाषा की आवाज़ नहीं है। आप डिवाइस की स्पीच सेटिंग्स में जोड़ सकते हैं'],
    ['Translate', 'అనువదించు', 'अनुवाद करें'], ['Translating', 'అనువదిస్తోంది', 'अनुवाद हो रहा है'], ['Listen', 'వినండి', 'सुनें'], ['Hide translation', 'అనువాదం దాచు', 'अनुवाद छिपाएँ'],
    ['Live translation', 'లైవ్ అనువాదం', 'लाइव अनुवाद'],
    ['Translate what others say and write into my language', 'ఇతరులు చెప్పేది, రాసేది నా భాషలోకి అనువదించు', 'दूसरे जो कहें और लिखें उसे मेरी भाषा में अनुवाद करें'],
    ['Translate new chat messages automatically', 'కొత్త చాట్ సందేశాలను ఆటోమేటిక్‌గా అనువదించు', 'नए चैट संदेश अपने आप अनुवाद करें'],
    ['Read translations aloud', 'అనువాదాలను గట్టిగా చదివి వినిపించు', 'अनुवाद ज़ोर से पढ़कर सुनाएँ'],
    ['Show the original words too', 'అసలు మాటలు కూడా చూపించు', 'मूल शब्द भी दिखाएँ'],
    ['Only text is translated, through this server and the translation service named when you turn it on. Private messages are translated only when you tap Translate on them. Reading aloud uses this device’s own voice, not the speaker’s. Translations can be wrong', 'టెక్స్ట్ మాత్రమే అనువదించబడుతుంది — ఈ సర్వర్ ద్వారా, ఆన్ చేసినప్పుడు చెప్పిన అనువాద సేవతో. ప్రైవేట్ సందేశాలు మీరు వాటిపై అనువదించు నొక్కినప్పుడే అనువదించబడతాయి. గట్టిగా చదవడానికి ఈ పరికరం స్వంత వాయిస్ వాడతారు, మాట్లాడేవారిది కాదు. అనువాదాలు తప్పు కావచ్చు', 'सिर्फ़ टेक्स्ट का अनुवाद होता है — इस सर्वर और चालू करते समय बताई गई अनुवाद सेवा के ज़रिए। निजी संदेश तभी अनुवाद होते हैं जब आप उन पर अनुवाद करें दबाएँ। ज़ोर से पढ़ने में इसी डिवाइस की अपनी आवाज़ इस्तेमाल होती है, बोलने वाले की नहीं। अनुवाद गलत हो सकते हैं'],
    ["Already working (beta): live captions translated for each listener, translated chat messages, and an optional read-aloud with the listener's own device voice. 🛠️ Not built yet: translated speech in the speaker's own voice", 'ఇప్పటికే పనిచేస్తోంది (బీటా): ప్రతి వినేవారికి అనువదించిన లైవ్ క్యాప్షన్లు, అనువదించిన చాట్ సందేశాలు, వినేవారి పరికర వాయిస్‌తో ఐచ్ఛిక గట్టిగా చదవడం. 🛠️ ఇంకా లేదు: మాట్లాడేవారి స్వంత గొంతుతో అనువదించిన ప్రసంగం', 'पहले से काम कर रहा है (बीटा): हर सुनने वाले के लिए अनुवादित लाइव कैप्शन, अनुवादित चैट संदेश, और सुनने वाले के डिवाइस की आवाज़ में वैकल्पिक ज़ोर से पढ़ना। 🛠️ अभी नहीं बना: बोलने वाले की अपनी आवाज़ में अनुवादित भाषण'],
    /* ---- more menu ---- */
    ['Stop sharing screen', 'స్క్రీన్ షేరింగ్ ఆపండి', 'स्क्रीन शेयरिंग रोकें'], ['Lower hand', 'చేయి దించండి', 'हाथ नीचे करें'],
    ['Help me understand', 'నాకు అర్థమయ్యేలా సహాయం చేయండి', 'मुझे समझने में मदद करें'], ['Invite people', 'వ్యక్తులను ఆహ్వానించండి', 'लोगों को आमंत्रित करें'],
    ['Groups', 'గ్రూపులు', 'ग्रुप'], ['Audio only (save data)', 'ఆడియో మాత్రమే (డేటా ఆదా)', 'सिर्फ़ ऑडियो (डेटा बचाएँ)'],
    ['Turn video back on (leave audio-only)', 'వీడియో మళ్లీ ఆన్ చేయండి (ఆడియో-మాత్రమే నుండి బయటకు)', 'वीडियो फिर चालू करें (सिर्फ़ ऑडियो से बाहर)'],
    ['Live captions (beta)', 'లైవ్ క్యాప్షన్లు (బీటా)', 'लाइव कैप्शन (बीटा)'], ['Captions: on', 'క్యాప్షన్లు: ఆన్', 'कैप्शन: चालू'], ['Flip camera', 'కెమెరా తిప్పండి', 'कैमरा पलटें'],
    ['Settings', 'సెట్టింగ్‌లు', 'सेटिंग्स'], ['Save chat to a file', 'చాట్‌ను ఫైల్‌గా సేవ్ చేయండి', 'चैट को फ़ाइल में सहेजें'], ['Copy chat', 'చాట్ కాపీ చేయండి', 'चैट कॉपी करें'],
    ['Record meeting (saved on your device)', 'మీటింగ్ రికార్డ్ చేయండి (మీ పరికరంలో సేవ్ అవుతుంది)', 'मीटिंग रिकॉर्ड करें (आपके डिवाइस पर सहेजी जाएगी)'],
    ['Stop recording', 'రికార్డింగ్ ఆపండి', 'रिकॉर्डिंग रोकें'], ['Recording', 'రికార్డింగ్', 'रिकॉर्डिंग'],
    ['Chat saved to your device', 'చాట్ మీ పరికరంలో సేవ్ అయింది', 'चैट आपके डिवाइस पर सहेजी गई'], ['Chat copied', 'చాట్ కాపీ అయింది', 'चैट कॉपी हो गई'],
    ['No messages to save yet', 'సేవ్ చేయడానికి ఇంకా సందేశాలు లేవు', 'सहेजने के लिए अभी कोई संदेश नहीं'],
    ['Recording - the file is saved on your device when you stop', 'రికార్డింగ్ జరుగుతోంది - ఆపినప్పుడు ఫైల్ మీ పరికరంలో సేవ్ అవుతుంది', 'रिकॉर्डिंग चल रही है - रोकने पर फ़ाइल आपके डिवाइस पर सहेजी जाएगी'],
    ['This browser cannot record. Try Chrome or Edge', 'ఈ బ్రౌజర్ రికార్డ్ చేయలేదు. Chrome లేదా Edge ప్రయత్నించండి', 'यह ब्राउज़र रिकॉर्ड नहीं कर सकता। Chrome या Edge आज़माएँ'],

    /* ---- leave ---- */
    ['Leave or end the meeting', 'మీటింగ్ నుండి వెళ్లాలా లేక ముగించాలా', 'मीटिंग छोड़ें या समाप्त करें'],
    ['If you leave, others can keep talking. You can rejoin from this browser', 'మీరు వెళ్లినా ఇతరులు మాట్లాడుకోవచ్చు. ఈ బ్రౌజర్ నుండి మళ్లీ చేరవచ్చు', 'आप छोड़ेंगे तो बाकी लोग बात करते रह सकते हैं। इसी ब्राउज़र से फिर शामिल हो सकते हैं'],
    ['End meeting for everyone', 'అందరికీ మీటింగ్ ముగించండి', 'सबके लिए मीटिंग समाप्त करें'], ['Stay', 'ఉండండి', 'रुकें'], ['Cancel', 'రద్దు', 'रद्द करें'],
    ['Remove', 'తొలగించు', 'हटाएँ'], ['Close', 'మూసివేయి', 'बंद करें'], ['Close panel', 'ప్యానెల్ మూసివేయండి', 'पैनल बंद करें'], ['Open', 'తెరవండి', 'खोलें'],
    ['They will be removed and cannot rejoin this meeting', 'వారిని తొలగిస్తారు, ఈ మీటింగ్‌లో మళ్లీ చేరలేరు', 'उन्हें हटा दिया जाएगा और वे इस मीटिंग में फिर शामिल नहीं हो सकेंगे'],
    ['You ended the meeting for everyone', 'మీరు అందరికీ మీటింగ్ ముగించారు', 'आपने सबके लिए मीटिंग समाप्त कर दी'],

    /* ---- chat ---- */
    ['Type a message', 'సందేశం టైప్ చేయండి', 'संदेश लिखें'], ['Message', 'సందేశం', 'संदेश'], ['Send message', 'సందేశం పంపండి', 'संदेश भेजें'],
    ['Send to', 'ఎవరికి పంపాలి', 'किसे भेजें'], ['Everyone', 'అందరూ', 'सभी'], ['Emoji', 'ఎమోజీ', 'इमोजी'], ['Emojis', 'ఎమోజీలు', 'इमोजी'],
    ['Slow down a little', 'కొంచెం నెమ్మదిగా', 'थोड़ा धीरे'], ['Sent to everyone', 'అందరికీ పంపబడింది', 'सभी को भेजा गया'],
    ['Recent', 'ఇటీవలివి', 'हाल के'], ['Smileys', 'స్మైలీలు', 'स्माइली'], ['Gestures', 'సంజ్ఞలు', 'इशारे'], ['Hearts', 'హృదయాలు', 'दिल'],
    ['Celebrate', 'వేడుక', 'जश्न'], ['Nature', 'ప్రకృతి', 'प्रकृति'], ['Food', 'ఆహారం', 'खाना'], ['More emojis', 'మరిన్ని ఎమోజీలు', 'और इमोजी'],

    /* ---- people ---- */
    ['People here', 'ఇక్కడి వ్యక్తులు', 'यहाँ मौजूद लोग'], ['Participants', 'పాల్గొనేవారు', 'प्रतिभागी'], ['Host controls', 'హోస్ట్ నియంత్రణలు', 'होस्ट नियंत्रण'],
    ['Mute all', 'అందరినీ మ్యూట్ చేయండి', 'सबको म्यूट करें'], ['Admitted', 'అనుమతించారు', 'अनुमति दी गई'], ['Meeting unlocked', 'మీటింగ్ అన్‌లాక్ అయింది', 'मीटिंग अनलॉक हुई'],
    ['Waiting room off', 'వెయిటింగ్ రూమ్ ఆఫ్', 'वेटिंग रूम बंद'], ['Meeting locked', 'మీటింగ్ లాక్ అయింది', 'मीटिंग लॉक हुई'],

    /* ---- groups ---- */
    ['Make groups', 'గ్రూపులు చేయండి', 'ग्रुप बनाएँ'], ['Check who is where', 'ఎవరు ఎక్కడ ఉన్నారో చూడండి', 'देखें कौन कहाँ है'], ['Start', 'ప్రారంభించండి', 'शुरू करें'],
    ['Number of groups', 'గ్రూపుల సంఖ్య', 'ग्रुप की संख्या'], ['Auto-split people', 'వ్యక్తులను ఆటోమేటిక్‌గా విభజించండి', 'लोगों को अपने आप बाँटें'], ['Empty groups', 'ఖాళీ గ్రూపులు', 'खाली ग्रुप'],
    ['Start group rooms', 'గ్రూప్ రూమ్‌లు ప్రారంభించండి', 'ग्रुप रूम शुरू करें'], ['Bring everyone back', 'అందరినీ వెనక్కి తీసుకురండి', 'सबको वापस लाएँ'],
    ['No groups yet. Make some above', 'ఇంకా గ్రూపులు లేవు. పైన కొన్ని చేయండి', 'अभी कोई ग्रुप नहीं। ऊपर कुछ बनाएँ'], ['Announce', 'ప్రకటించండి', 'घोषणा करें'],
    ['Message to all groups', 'అన్ని గ్రూపులకు సందేశం', 'सभी ग्रुप को संदेश'], ['Main', 'ప్రధాన', 'मुख्य'], ['Go to the main room', 'ప్రధాన గదికి వెళ్లండి', 'मुख्य कमरे में जाएँ'],
    ['Back to the main room', 'ప్రధాన గదికి తిరిగి', 'मुख्य कमरे में वापस'], ['Groups created', 'గ్రూపులు సృష్టించబడ్డాయి', 'ग्रुप बन गए'], ['Groups started', 'గ్రూపులు ప్రారంభమయ్యాయి', 'ग्रुप शुरू हो गए'],
    ['Group rooms are running', 'గ్రూప్ రూమ్‌లు నడుస్తున్నాయి', 'ग्रुप रूम चल रहे हैं'], ['Groups are ready. Press Start when you are ready', 'గ్రూపులు సిద్ధం. సిద్ధమైతే ప్రారంభించు నొక్కండి', 'ग्रुप तैयार हैं। तैयार होने पर शुरू दबाएँ'],
    ['Split people into small group rooms. Each group has its own video and chat. You can visit any group', 'వ్యక్తులను చిన్న గ్రూప్ రూమ్‌లుగా విభజించండి. ప్రతి గ్రూపుకు సొంత వీడియో, చాట్ ఉంటాయి. మీరు ఏ గ్రూపునైనా సందర్శించవచ్చు', 'लोगों को छोटे ग्रुप रूम में बाँटें। हर ग्रुप का अपना वीडियो और चैट होता है। आप किसी भी ग्रुप में जा सकते हैं'],
    ['Returning to the main room', 'ప్రధాన గదికి తిరిగి వెళ్తున్నారు', 'मुख्य कमरे में लौट रहे हैं'], ['You are in the main room', 'మీరు ప్రధాన గదిలో ఉన్నారు', 'आप मुख्य कमरे में हैं'],
    ['Back in the main room', 'మళ్లీ ప్రధాన గదిలో', 'फिर से मुख्य कमरे में'],
    ['The host can split everyone into small groups. You will be moved automatically when it starts', 'హోస్ట్ అందరినీ చిన్న గ్రూపులుగా విభజించవచ్చు. ప్రారంభమైనప్పుడు మిమ్మల్ని ఆటోమేటిక్‌గా తరలిస్తారు', 'होस्ट सबको छोटे ग्रुप में बाँट सकते हैं। शुरू होने पर आप अपने आप चले जाएँगे'],

    /* ---- invite ---- */
    ['Meeting link', 'మీటింగ్ లింక్', 'मीटिंग लिंक'], ['Code', 'కోడ్', 'कोड'], ['Copy', 'కాపీ', 'कॉपी'], ['Copy invite', 'ఆహ్వానం కాపీ చేయండి', 'निमंत्रण कॉपी करें'],
    ['Scan with a phone camera', 'ఫోన్ కెమెరాతో స్కాన్ చేయండి', 'फ़ोन कैमरे से स्कैन करें'], ['Email', 'ఇమెయిల్', 'ईमेल'], ['Add to calendar', 'క్యాలెండర్‌లో చేర్చండి', 'कैलेंडर में जोड़ें'],
    ['Could not copy. Select the text and copy it manually', 'కాపీ కాలేదు. టెక్స్ట్ ఎంచుకుని మీరే కాపీ చేయండి', 'कॉपी नहीं हो सका। टेक्स्ट चुनकर खुद कॉपी करें'],
    ['The password is not included in the message. Send it separately', 'సందేశంలో పాస్‌వర్డ్ లేదు. దాన్ని విడిగా పంపండి', 'संदेश में पासवर्ड शामिल नहीं है। उसे अलग से भेजें'],
    ['Diagnostics copied', 'డయాగ్నోస్టిక్స్ కాపీ అయ్యాయి', 'डायग्नोस्टिक्स कॉपी हो गए'], ['Could not copy', 'కాపీ చేయలేకపోయాం', 'कॉपी नहीं हो सका'],

    /* ---- settings ---- */
    ['Audio & video', 'ఆడియో & వీడియో', 'ऑडियो और वीडियो'], ['Microphone', 'మైక్రోఫోన్', 'माइक्रोफ़ोन'], ['Speaker', 'స్పీకర్', 'स्पीकर'],
    ['Mirror my video', 'నా వీడియోను అద్దంలా చూపించు', 'मेरा वीडियो मिरर करें'], ['Noise suppression & echo cancel', 'శబ్దం తగ్గింపు & ఎకో రద్దు', 'शोर कम करना और इको रद्द करना'],
    ['Data usage', 'డేటా వినియోగం', 'डेटा उपयोग'], ['Data use', 'డేటా వినియోగం', 'डेटा उपयोग'], ['Data', 'డేటా', 'डेटा'],
    ['Auto (best quality)', 'ఆటో (ఉత్తమ నాణ్యత)', 'ऑटो (सर्वोत्तम गुणवत्ता)'], ['Low data', 'తక్కువ డేటా', 'कम डेटा'], ['Data saver', 'డేటా సేవర్', 'डेटा सेवर'], ['Audio only', 'ఆడియో మాత్రమే', 'सिर्फ़ ऑडियो'],
    ['Language', 'భాష', 'भाषा'], ['My language', 'నా భాష', 'मेरी भाषा'], ['I speak', 'నేను మాట్లాడేది', 'मैं बोलता/बोलती हूँ'], ['Layout', 'లేఅవుట్', 'लेआउट'], ['Grid', 'గ్రిడ్', 'ग्रिड'], ['Speaker view', 'స్పీకర్ వ్యూ', 'स्पीकर व्यू'],
    ['Live captions of my voice (beta)', 'నా గొంతు లైవ్ క్యాప్షన్లు (బీటా)', 'मेरी आवाज़ के लाइव कैप्शन (बीटा)'], ['Auto', 'ఆటో', 'ऑटो'], ['Default', 'డిఫాల్ట్', 'डिफ़ॉल्ट'],
    ['Captions use your browser’s speech service, which may send your voice to its provider (for example Google in Chrome). Others see the text', 'క్యాప్షన్లు మీ బ్రౌజర్ స్పీచ్ సేవను వాడతాయి; అది మీ గొంతును దాని ప్రొవైడర్‌కు (ఉదా. Chrome లో Google) పంపవచ్చు. ఇతరులకు టెక్స్ట్ కనిపిస్తుంది', 'कैप्शन आपके ब्राउज़र की स्पीच सेवा का उपयोग करते हैं, जो आपकी आवाज़ उसके प्रदाता (जैसे Chrome में Google) को भेज सकती है। दूसरों को टेक्स्ट दिखता है'],
    ['Copy diagnostics (for support)', 'డయాగ్నోస్టిక్స్ కాపీ చేయండి (సపోర్ట్ కోసం)', 'डायग्नोस्टिक्स कॉपी करें (सपोर्ट के लिए)'],
    ['Camera/mic permission was denied. Click the 🔒 icon in the address bar and allow access', 'కెమెరా/మైక్ అనుమతి నిరాకరించబడింది. అడ్రస్ బార్‌లోని 🔒 చిహ్నం నొక్కి అనుమతించండి', 'कैमरा/माइक की अनुमति अस्वीकृत हुई। एड्रेस बार में 🔒 आइकन दबाकर अनुमति दें'],
    ['No camera or microphone was found on this device', 'ఈ పరికరంలో కెమెరా లేదా మైక్రోఫోన్ దొరకలేదు', 'इस डिवाइस पर कैमरा या माइक्रोफ़ोन नहीं मिला'],
    ['Your camera/mic is being used by another app. Close it and try again', 'మీ కెమెరా/మైక్ మరో యాప్ వాడుతోంది. దాన్ని మూసి మళ్లీ ప్రయత్నించండి', 'आपका कैमरा/माइक दूसरा ऐप उपयोग कर रहा है। उसे बंद करके फिर कोशिश करें'],
    ['Camera/mic need a secure page (https://). You can still join and chat', 'కెమెరా/మైక్‌కు సురక్షిత పేజీ (https://) కావాలి. అయినా చేరి చాట్ చేయవచ్చు', 'कैमरा/माइक के लिए सुरक्षित पेज (https://) चाहिए। फिर भी शामिल होकर चैट कर सकते हैं'],

    /* ---- help me understand ---- */
    ['I need', 'నాకు కావాలి', 'मुझे चाहिए'], ['Please repeat that', 'దయచేసి మళ్లీ చెప్పండి', 'कृपया दोबारा बताइए'],
    ['Please speak a little slower', 'దయచేసి కొంచెం నెమ్మదిగా మాట్లాడండి', 'कृपया थोड़ा धीरे बोलिए'], ['Please explain in simple words', 'దయచేసి సులభమైన మాటల్లో వివరించండి', 'कृपया आसान शब्दों में समझाइए'],
    ['I cannot hear you well', 'మీరు నాకు సరిగా వినిపించడం లేదు', 'मुझे आपकी आवाज़ ठीक से नहीं आ रही'], ['I cannot see the shared screen', 'షేర్ చేసిన స్క్రీన్ నాకు కనిపించడం లేదు', 'मुझे शेयर की गई स्क्रीन नहीं दिख रही'],
    ['I have a question', 'నాకు ఒక ప్రశ్న ఉంది', 'मेरा एक सवाल है'], ['Keyboard shortcuts', 'కీబోర్డ్ షార్ట్‌కట్‌లు', 'कीबोर्ड शॉर्टकट'],
    ['Mic on/off', 'మైక్ ఆన్/ఆఫ్', 'माइक चालू/बंद'], ['Camera on/off', 'కెమెరా ఆన్/ఆఫ్', 'कैमरा चालू/बंद'], ['Invite', 'ఆహ్వానం', 'निमंत्रण'],
    ['Tap one to quietly tell everyone what you need. These signals are sent as a chat message and an emoji', 'మీకేం కావాలో అందరికీ నెమ్మదిగా తెలియజేయడానికి ఒకటి నొక్కండి. ఈ సంకేతాలు చాట్ సందేశం, ఎమోజీగా వెళ్తాయి', 'अपनी ज़रूरत चुपचाप सबको बताने के लिए एक दबाएँ। ये संकेत चैट संदेश और इमोजी के रूप में जाते हैं'],

    /* ---- hosts ---- */
    ['Not the host', 'హోస్ట్ కాదు', 'होस्ट नहीं'],
    ['You', 'మీరు', 'आप'], ['TalkWorld meeting', 'TalkWorld మీటింగ్', 'TalkWorld मीटिंग'],
    ['Direct peer-to-peer', 'డైరెక్ట్ పీర్-టు-పీర్', 'डायरेक्ट पीयर-टू-पीयर'], ['Demo (this browser only)', 'డెమో (ఈ బ్రౌజర్‌లో మాత్రమే)', 'डेमो (सिर्फ़ इसी ब्राउज़र में)'],
    ['Interface language', 'ఇంటర్‌ఫేస్ భాష', 'इंटरफ़ेस भाषा'],

    /* ---- home page ---- */
    ['One World. Every Language. One Voice', 'ఒక ప్రపంచం. ప్రతి భాష. ఒకే స్వరం', 'एक दुनिया। हर भाषा। एक आवाज़'],
    ['One World', 'ఒక ప్రపంచం', 'एक दुनिया'], ['Every Language', 'ప్రతి భాష', 'हर भाषा'], ['One Voice', 'ఒకే స్వరం', 'एक आवाज़'],
    ['Free-first · Meetings are live', 'ముందు ఉచితం · మీటింగ్‌లు లైవ్‌లో ఉన్నాయి', 'पहले मुफ़्त · मीटिंग लाइव हैं'],
    ['Live Meetings, Made Simple', 'లైవ్ మీటింగ్‌లు, సులభంగా', 'लाइव मीटिंग, आसान तरीके से'],
    ['Open the real meeting room', 'నిజమైన మీటింగ్ రూమ్ తెరవండి', 'असली मीटिंग रूम खोलें'],
    ['What works today', 'ఈ రోజు ఏమి పనిచేస్తుంది', 'आज क्या काम करता है'], ['Working now', 'ఇప్పుడు పనిచేస్తోంది', 'अभी काम कर रहा है'],
    ['Everything for a smooth call', 'సాఫీ కాల్ కోసం అన్నీ', 'सहज कॉल के लिए सब कुछ'],
    ['Built for phones first, with desktop and tablet layouts that scale up', 'ముందు ఫోన్ల కోసం రూపొందించబడింది, డెస్క్‌టాప్, టాబ్లెట్ లేఅవుట్‌లకు కూడా సరిపోతుంది', 'पहले फ़ोन के लिए बनाया गया, डेस्कटॉप और टैबलेट लेआउट में भी फैलता है'],
    ['AI Voice Translation', 'AI వాయిస్ అనువాదం', 'AI वॉइस अनुवाद'], ['Help Me Understand', 'నాకు అర్థమయ్యేలా సహాయం', 'मुझे समझने में मदद'],
    ['Next step — not built yet', 'తదుపరి దశ — ఇంకా నిర్మించలేదు', 'अगला कदम — अभी बना नहीं है'],
    ['Meetings and translated captions work today; voice-to-voice translation is still to come', 'మీటింగ్‌లు, అనువదించిన క్యాప్షన్లు ఈ రోజే పనిచేస్తాయి; వాయిస్-టు-వాయిస్ అనువాదం ఇంకా రావాలి', 'मीटिंग और अनुवादित कैप्शन आज काम करते हैं; वॉइस-टू-वॉइस अनुवाद आना बाकी है'],
    ['Skip to content', 'కంటెంట్‌కు వెళ్లండి', 'सामग्री पर जाएँ'], ['Legal', 'చట్టపరమైన', 'कानूनी'],
    ['Meeting', 'మీటింగ్', 'मीटिंग'], ['Live Meetings', 'లైవ్ మీటింగ్‌లు', 'लाइव मीटिंग'],
  ];

  /* strings with a name or number inside. $1 is filled in from the English text. */
  const PATTERNS = [
    [/^(.+) \(You\)$/, '$1 (మీరు)', '$1 (आप)'],
    [/^(.+) \(private\)$/, '$1 (ప్రైవేట్)', '$1 (निजी)'],
    [/^In this room \((\d+)\)$/, 'ఈ గదిలో ($1)', 'इस कमरे में ($1)'],
    [/^Message (.+)$/, '$1 కి సందేశం', '$1 को संदेश'],
    [/^Mute (.+)$/, '$1 ను మ్యూట్ చేయండి', '$1 को म्यूट करें'],
    [/^Remove (.+)$/, '$1 ను తొలగించండి', '$1 को हटाएँ'],
    [/^Options for (.+)$/, '$1 కోసం ఎంపికలు', '$1 के लिए विकल्प'],
    [/^(.+) joined$/, '$1 చేరారు', '$1 शामिल हुए'],
    [/^(.+) left$/, '$1 వెళ్లిపోయారు', '$1 चले गए'],
    [/^(.+) wants to join$/, '$1 చేరాలనుకుంటున్నారు', '$1 शामिल होना चाहते हैं'],
    [/^(.+) raised a hand$/, '$1 చేయి ఎత్తారు', '$1 ने हाथ उठाया'],
    [/^Admitted (.+)$/, '$1 ను అనుమతించారు', '$1 को अनुमति दी गई'],
    [/^Removed (.+)$/, '$1 ను తొలగించారు', '$1 को हटा दिया गया'],
    [/^You are in (.+)$/, 'మీరు $1 లో ఉన్నారు', 'आप $1 में हैं'],
    [/^Moving you to (.+)$/, 'మిమ్మల్ని $1 కి తరలిస్తున్నాం', 'आपको $1 में ले जा रहे हैं'],
    [/^Code: (.+)$/, 'కోడ్: $1', 'कोड: $1'],
    [/^React (.+)$/, 'స్పందించండి $1', 'रिएक्ट करें $1'],
    [/^Emoji (.+)$/, 'ఎమోజీ $1', 'इमोजी $1'],
    [/^Could not send your (microphone|camera|screen)\. Check your connection$/, 'మీ $1 పంపలేకపోయాం. కనెక్షన్ చూడండి', 'आपका $1 नहीं भेज सके। कनेक्शन जाँचें'],
  ];

  /* ---- build lookup tables ---- */
  const TABLE = { te: new Map(), hi: new Map() };
  for (const [en, te, hi] of ROWS) { TABLE.te.set(en, te); TABLE.hi.set(en, hi); }

  // Leading/trailing emoji, symbols and sentence marks are kept as they are; only the words are translated.
  const SPLIT = /^((?:\d+[.)]\s*)?[\s\p{S}\p{Extended_Pictographic}️‍]*)([\s\S]*?)([\s\p{S}\p{Extended_Pictographic}️‍…!?.:]*)$/u;
  const HAS_WORD = /[A-Za-z]{2}/;

  function translate(text, lang) {
    if (lang === 'en' || !TABLE[lang] || !text) return text;
    const lead = (text.match(/^\s*/) || [''])[0];
    const trail = (text.match(/\s*$/) || [''])[0];
    const body = text.slice(lead.length, text.length - trail.length);
    if (!body || !HAS_WORD.test(body)) return text;
    const m = SPLIT.exec(body);
    if (!m) return text;
    const [, pre, core, post] = m;
    if (!core) return text;
    let out = TABLE[lang].get(core);
    if (out === undefined) {
      const idx = lang === 'te' ? 1 : 2;
      for (const p of PATTERNS) {
        const mm = p[0].exec(core);
        if (mm) { out = p[idx].replace(/\$(\d)/g, (_, i) => mm[Number(i)] || ''); break; }
      }
    }
    if (out === undefined) return text;
    return lead + pre + out + (lang === 'hi' ? post.replace(/\./g, '।') : post) + trail;
  }

  /* ---- language choice (English stays the default until the person picks another) ---- */
  const stored = () => safe(() => { const v = JSON.parse(global.localStorage.getItem(KEY)); return typeof v === 'string' ? v : null; }, null);
  let lang = (() => { const s = stored(); return LANGS.some((l) => l[0] === s) ? s : 'en'; })();

  /* ---- DOM translation ---- */
  const SKIP = 'script,style,noscript,textarea,input,.msg:not(.sys),.name,.who,[data-notr],[contenteditable="true"]';
  const ATTRS = ['title', 'aria-label', 'placeholder'];
  const textRec = new WeakMap(); // text node -> { en, out }
  const attrRec = new WeakMap(); // element -> { attr: { en, out } }

  const skipped = (node) => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    return !el || Boolean(el.closest && el.closest(SKIP));
  };

  function doText(n) {
    if (skipped(n)) return;
    const v = n.nodeValue;
    if (!v) return;
    const rec = textRec.get(n);
    if (rec && rec.out === v) { // our own write (or unchanged): re-evaluate from the English original
      const out = translate(rec.en, lang);
      if (out !== v) { rec.out = out; n.nodeValue = out; }
      return;
    }
    const out = translate(v, lang);
    textRec.set(n, { en: v, out });
    if (out !== v) n.nodeValue = out;
  }

  function doAttr(el, a) {
    if (!el.getAttribute || (el.closest && el.closest('[data-notr]'))) return;
    const v = el.getAttribute(a);
    if (!v) return;
    let rec = attrRec.get(el);
    if (!rec) { rec = {}; attrRec.set(el, rec); }
    const r = rec[a];
    if (r && r.out === v) {
      const out = translate(r.en, lang);
      if (out !== v) { r.out = out; el.setAttribute(a, out); }
      return;
    }
    const out = translate(v, lang);
    rec[a] = { en: v, out };
    if (out !== v) el.setAttribute(a, out);
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1) return;
    if (root.closest && root.closest('script,style,[data-notr]')) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) doText(n);
    const els = [root, ...root.querySelectorAll('[title],[aria-label],[placeholder]')];
    for (const el of els) for (const a of ATTRS) if (el.hasAttribute && el.hasAttribute(a)) doAttr(el, a);
  }

  let observer = null;
  function start() {
    if (observer || typeof MutationObserver !== 'function' || !document.body) return;
    observer = new MutationObserver((muts) => {
      if (lang === 'en' && !pending) return; // nothing was ever translated: nothing to do
      for (const m of muts) {
        try {
          if (m.type === 'characterData') doText(m.target);
          else if (m.type === 'attributes') doAttr(m.target, m.attributeName);
          else for (const n of m.addedNodes) walk(n);
        } catch { /* never break the app because of a label */ }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  let pending = false; // true once we have translated something (so switching back to English can restore it)

  function apply() {
    if (!document.body) return;
    if (lang !== 'en') pending = true;
    start();
    try {
      walk(document.body);
      if (document.title) {
        const t = document.documentElement.dataset.twTitle || document.title;
        document.documentElement.dataset.twTitle = t;
        document.title = translate(t, lang);
      }
      document.documentElement.lang = lang;
    } catch (e) { console.warn('[TW] language update failed', e); }
  }

  function setLang(next) {
    if (!LANGS.some((l) => l[0] === next)) return;
    lang = next;
    try { global.localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage may be blocked */ }
    apply();
    for (const fn of listeners) { try { fn(next); } catch { /* ignore */ } }
  }

  const listeners = new Set();

  /** A <select> that switches the interface language. */
  function picker() {
    const sel = document.createElement('select');
    sel.className = 'input langpick';
    sel.setAttribute('aria-label', 'Interface language');
    sel.setAttribute('data-notr', '1');
    for (const [code, name] of LANGS) {
      const o = document.createElement('option');
      o.value = code;
      o.textContent = '🌐 ' + name;
      if (code === lang) o.selected = true;
      sel.append(o);
    }
    sel.addEventListener('change', () => setLang(sel.value));
    listeners.add((l) => { sel.value = l; });
    return sel;
  }

  TW.i18n = { LANGS, get lang() { return lang; }, set: setLang, apply, picker, translate: (s) => translate(s, lang), _table: TABLE, _rows: ROWS, _patterns: PATTERNS, onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  TW.t = (s) => translate(s, lang);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
})(window);
