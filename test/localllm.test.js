'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib/localllm');

test('normalizeBaseUrl: accepts loopback and private LAN hosts', () => {
  assert.equal(L.normalizeBaseUrl('http://localhost:11434/v1/'), 'http://localhost:11434/v1');
  assert.equal(L.normalizeBaseUrl(' http://127.0.0.1:1234/v1 '), 'http://127.0.0.1:1234/v1');
  assert.equal(L.normalizeBaseUrl('http://[::1]:1234/v1'), 'http://[::1]:1234/v1');
  assert.equal(L.normalizeBaseUrl('https://10.0.0.5/v1'), 'https://10.0.0.5/v1');
  assert.equal(L.normalizeBaseUrl('http://172.20.1.1:8080/v1'), 'http://172.20.1.1:8080/v1');
  assert.equal(L.normalizeBaseUrl('http://192.168.1.10:11434/v1'), 'http://192.168.1.10:11434/v1');
  assert.equal(L.normalizeBaseUrl('http://pc-sala.local:1234/v1'), 'http://pc-sala.local:1234/v1');
});

test('normalizeBaseUrl: rejects public hosts, other schemes and bad input', () => {
  for (const u of ['https://api.openai.com/v1', 'http://8.8.8.8/v1', 'http://172.32.0.1/v1', 'http://192.169.0.1/v1', 'http://localhost.evil.com/v1']) {
    assert.throws(() => L.normalizeBaseUrl(u), /segurança/);
  }
  for (const u of ['', 'localhost:11434', 'ftp://localhost/v1', 'file:///etc/passwd', 'http://user:pw@localhost/v1', null]) {
    assert.throws(() => L.normalizeBaseUrl(u), /Endereço inválido/);
  }
});

test('toOpenAITools: wraps schema in function format', () => {
  const [t] = L.toOpenAITools([{ name: 'x', description: 'd', schema: { type: 'object', properties: {} }, run() {} }]);
  assert.deepEqual(t, { type: 'function', function: { name: 'x', description: 'd', parameters: { type: 'object', properties: {} } } });
});

test('toOpenAIMessages / tool messages', () => {
  const m = L.toOpenAIMessages([{ role: 'user', content: 'oi' }], 'sys');
  assert.deepEqual(m, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'oi' }]);
  const a = L.assistantToolMessage('', [{ id: 'c1', name: 'get_ppr', input: { year: 2026 } }]);
  assert.deepEqual(a, { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_ppr', arguments: '{"year":2026}' } }] });
  assert.deepEqual(L.toolResultMessages([{ id: 'c1', result: { a: 1 } }]), [{ role: 'tool', tool_call_id: 'c1', content: '{"a":1}' }]);
});

test('applyChunk: joins streamed text and tool call fragments', () => {
  const st = L.createStreamState();
  const text = [];
  const chunks = [
    { choices: [{ delta: { content: 'Ol' } }] },
    { choices: [{ delta: { content: 'á' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_tax_year', arguments: '{"ye' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ar":2025}' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, id: 'c2', function: { name: 'get_ppr', arguments: { } } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } },
  ];
  for (const c of chunks) L.applyChunk(st, c, (d) => text.push(d));
  assert.equal(st.text, 'Olá');
  assert.deepEqual(text, ['Ol', 'á']);
  assert.equal(st.finish, 'tool_calls');
  assert.equal(st.usage.prompt_tokens, 5);
  assert.deepEqual(L.finishCalls(st), [{ id: 'c1', name: 'get_tax_year', input: { year: 2025 } }, { id: 'c2', name: 'get_ppr', input: {} }]);
});

test('finishCalls: bad JSON arguments become empty input and missing id gets one', () => {
  const st = L.createStreamState();
  L.applyChunk(st, { choices: [{ delta: { tool_calls: [{ function: { name: 'get_overview', arguments: '{oops' } }] } }] });
  const [c] = L.finishCalls(st);
  assert.equal(c.name, 'get_overview');
  assert.deepEqual(c.input, {});
  assert.ok(c.id);
});
