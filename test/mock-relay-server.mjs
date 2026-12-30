// The real relay Worker behind a local port, with a fake Workers AI binding: used only by test/e2e_assist.py.
// GET /_state shows what the AI models were given.
import http from 'node:http';
import worker from '../cloudflare/translate-relay/worker.js';

const port = Number(process.argv[2] || 3299);
const KEY = process.argv[3] || 'e2e-relay-key-0123456789abcdef';
const asked = [];

const chat = (content) => ({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const AI = {
  run: async (model, input) => {
    if (model.includes('indictrans')) return { translations: input.text.map((t) => `తె ${t}`) };
    if (model.includes('m2m100')) return { translated_text: `[${input.target_lang}] ${input.text}` };
    const system = input.messages[0].content;
    if (system.startsWith('You summarize')) {
      asked.push({ task: 'summary', text: input.messages.at(-1).content });
      return chat('TOPICS\n- Payment bug\nDECISIONS\n- Demo on Tuesday\nNEXT STEPS\n- Arjun fixes it');
    }
    if (system.startsWith('You help a person')) {
      asked.push({ task: 'explain', text: input.messages.at(-1).content });
      return chat('It means the release must be ready by Friday.\n- release: a new version people can use.');
    }
    return chat('Hello');
  },
};

http.createServer(async (req, res) => {
  if (req.url === '/_state') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ asked }));
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const out = await worker.fetch(new Request('http://relay.test' + req.url, {
    method: req.method, headers: { authorization: req.headers.authorization || '' }, body: Buffer.concat(chunks),
  }), { AI, RELAY_KEY: KEY });
  res.writeHead(out.status, { 'content-type': 'application/json' });
  res.end(Buffer.from(await out.arrayBuffer()));
}).listen(port, '127.0.0.1', () => console.log('mock relay on', port));
