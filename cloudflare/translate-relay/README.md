# Translation relay (Cloudflare Worker)

Cloudflare's free translation model (Workers AI, `@cf/meta/m2m100-1.2b`) normally needs a Cloudflare **API token**
when it is called from another host such as Render. This tiny Worker removes that need: it runs inside Cloudflare,
where its `AI` binding is its own login. The TalkWorld server only needs a shared key.

`worker.js` answers in the same JSON shape as Cloudflare's REST API, so the server uses it with no code change.

## Telugu

Cloudflare's own `m2m100` model **does not know Telugu** (it answers "te is not one of …"). So every pair that
involves Telugu is handled inside this Worker, still on your Cloudflare account and still within the free allowance:

| Pair | How |
|---|---|
| English → Telugu | `@cf/ai4bharat/indictrans2-en-indic-1B`, a translation-only model. It has no way to follow instructions hidden in the text. Several sentences are sent as one list, which is much faster than one long text. |
| Telugu → English | `@cf/aisingapore/gemma-sea-lion-v4-27b-it` (a chat model). It only sees the text between `<text>` tags, after four examples in which instructions and questions are translated and not obeyed, and a text can never close the tag early. |
| Telugu ↔ any other language | through English: Telugu → English → other, or other → English → Telugu (two steps, so about 1–2 seconds) |
| everything else | `m2m100`, exactly as before |

Every Telugu → English answer is checked before it is used. It is refused when it is far shorter or longer than the text
(a model that obeyed "reply only with OK", or started repeating itself), is not mostly English letters, repeats a piece of
the Worker's own prompt, or was cut off. A refused answer is tried once more with `@cf/openai/gpt-oss-120b`, a bigger model
that is more careful about instructions inside the text (but about three times more costly); if that fails too, the Worker
answers `502` and the app simply shows no translation for that line. The backup is skipped when the first model already used
most of the 8 seconds the server waits.

What this does **not** guarantee:

- Translation quality was checked only on about twenty sentences (plain, code-mixed, Roman-script Telugu, long text, and
  sentences that tell the model what to do). They came out natural, but the machine can still be wrong, especially on rare words.
- An answer that passes all the checks is shown as it is. A speaker who words a sentence cleverly could, in rare cases, make
  the *translation* differ from what was said. They can already say or type anything in the meeting, so this gives them nothing new.
- Telugu → English costs about 6–10 neurons per caption line (the free allowance is 10,000 neurons a day for the whole account,
  shared with every other Workers AI use). English → Telugu is much cheaper (that model reports tokens, not neurons; by its published price it is about 1 neuron per line, which I did not measure). The TalkWorld server's own daily limit
  (`TRANSLATE_DAILY_CHARS`) keeps the total in range for a small group.

## Use it

1. Deploy `worker.js` as a Worker (name it `talkworld-translate`) with
   - an **AI binding** named `AI`
   - a **secret** named `RELAY_KEY` (at least 24 random characters; keep it private)
   - the `workers.dev` address switched on
2. On the TalkWorld server set (Render → Environment):

   | Variable | Value |
   |---|---|
   | `CLOUDFLARE_ACCOUNT_ID` | any 32-character hex id, for example your Cloudflare account id |
   | `CLOUDFLARE_AI_URL` | `https://talkworld-translate.<your-subdomain>.workers.dev/client/v4` |
   | `CLOUDFLARE_API_TOKEN` | the same value as the Worker's `RELAY_KEY` |
   | `TRANSLATE_PROVIDER` | `auto` (or leave it out) |

3. Redeploy. In the server log the line `"msg":"translate_probe"` should say `"ok":true`, and `"msg":"translate_probe_te"`
   should say `"ok":true,"back":true` (it translates "Hello" into Telugu and the Telugu back into English, checking only that Telugu
   letters and then English letters came back; the text is never logged).

## Updating the Worker

Upload the new `worker.js` to the same Worker. Keep the existing secret (in the API: `keep_bindings: ["secret_text"]`), so
`RELAY_KEY` and the Render settings stay as they are. Nothing needs to change on the server side.

## What it does and does not do

- Checks the shared key first (constant-time); without it every request gets `401`, and a Worker with no key set refuses everything.
- Serves one route only; a fixed list of four models; text must be 1–1000 characters; language codes must be 2–3 letters.
- Numbers, times and emoji (text without letters) are returned as they are on Telugu routes, with no model call.
- Stores nothing and logs nothing. Every error message is fixed words, so no message repeats the text.
- A language the model does not know gives `422` ("pair not supported"), so the app can say so; other failures give `502`.
- When the free daily allowance (10,000 neurons) is used up it answers `429` and the app shows its normal "limit reached" message.
- Keep `worker.js` free of backticks, dollar-brace and backslashes: it is pasted into a deploy script as it is.

## Change the key

Set a new `RELAY_KEY` secret on the Worker and the same value in `CLOUDFLARE_API_TOKEN` on the server, then redeploy the server.

## Tests

`npm test` runs `test/relay.test.mjs` (15 tests: key, route, input limits, Telugu in both directions and through English,
refused answers and the backup model, used-up allowance, no echo of the text) and, in `test/startup.test.mjs`, the start-up
Telugu check against this Worker.
