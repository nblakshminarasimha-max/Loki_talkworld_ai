import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.mjs';

test('each API call writes one JSON line with the route pattern, never the raw URL', async () => {
  const lines = [];
  const t = await boot({}, { log: (line) => lines.push(line) });
  try {
    await t.api('GET', '/api/meetings/TW-ABCDEF?token=SECRET123');
    await t.api('GET', '/api/nope');
    const parsed = lines.map((l) => JSON.parse(l));

    const meeting = parsed.find((p) => p.route === '/api/meetings/:id');
    assert.ok(meeting, 'the route pattern is logged');
    assert.equal(meeting.msg, 'request');
    assert.equal(meeting.method, 'GET');
    assert.equal(meeting.status, 404);
    assert.equal(meeting.level, 'warn');
    assert.equal(typeof meeting.ms, 'number');
    assert.equal(typeof meeting.t, 'string');

    const unknown = parsed.find((p) => p.route === 'unmatched');
    assert.ok(unknown, 'unknown API routes are logged as unmatched');
    assert.equal(unknown.status, 404);

    for (const l of lines) {
      assert.equal(l.includes('SECRET123'), false, 'query strings are never logged');
      assert.equal(l.includes('TW-ABCDEF'), false, 'meeting ids are never logged');
    }
  } finally {
    await t.close();
  }
});

test('health checks are not logged, and health reports uptime', async () => {
  const lines = [];
  const t = await boot({}, { log: (line) => lines.push(line) });
  try {
    const h = await t.api('GET', '/api/health');
    assert.equal(h.status, 200);
    assert.equal(typeof h.body.uptimeSeconds, 'number');
    assert.equal(lines.some((l) => l.includes('/api/health')), false);
  } finally {
    await t.close();
  }
});
