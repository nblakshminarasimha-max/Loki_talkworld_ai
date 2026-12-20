# Translation relay (Cloudflare Worker)

Cloudflare's free translation model (Workers AI, `@cf/meta/m2m100-1.2b`) normally needs a Cloudflare **API token**
when it is called from another host such as Render. This tiny Worker removes that need: it runs inside Cloudflare,
where its `AI` binding is its own login. The TalkWorld server only needs a shared key.

`worker.js` answers in the same JSON shape as Cloudflare's REST API, so the server uses it with no code change.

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

3. Redeploy. In the server log the line `"msg":"translate_probe"` should say `"ok":true`.

## What it does and does not do

- Checks the shared key first (constant-time); without it every request gets `401`, and a Worker with no key set refuses everything.
- Serves one route and one model only; text must be 1–1000 characters; language codes must be 2–3 letters.
- Stores nothing and logs nothing. Every error message is fixed words, so no message repeats the text.
- When the free daily allowance (10,000 neurons) is used up it answers `429` and the app shows its normal "limit reached" message.

## Change the key

Set a new `RELAY_KEY` secret on the Worker and the same value in `CLOUDFLARE_API_TOKEN` on the server, then redeploy the server.

## Tests

`npm test` runs `test/relay.test.mjs`, including a test that runs the server's own Cloudflare provider against this Worker.
