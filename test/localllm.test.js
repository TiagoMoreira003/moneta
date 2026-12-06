'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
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

test('normalizeBaseUrl: only the exact origin from the environment skips the private host rule', () => {
  const { origin } = L.presetFromEnv({ MONETA_LOCAL_URL: 'http://ollama:11434/v1', MONETA_LOCAL_MODEL: 'm' });
  assert.equal(L.normalizeBaseUrl('http://OLLAMA:11434/v1/', origin), 'http://ollama:11434/v1');
  assert.equal(L.normalizeBaseUrl('http://localhost:1234/v1', origin), 'http://localhost:1234/v1');
  for (const u of ['http://ollama/v1', 'http://ollama:80/v1', 'https://ollama:11434/v1', 'http://ollama.evil.com:11434/v1', 'http://evil.com:11434/v1', 'http://ollama.:11434/v1']) {
    assert.throws(() => L.normalizeBaseUrl(u, origin), /segurança/);
  }
  assert.throws(() => L.normalizeBaseUrl('http://u:p@ollama:11434/v1', origin), /Endereço inválido/);
  assert.throws(() => L.normalizeBaseUrl('http://ollama:11434/v1'), /segurança/);
});

test('presetFromEnv: needs a valid URL and a model', () => {
  assert.deepEqual(L.presetFromEnv({ MONETA_LOCAL_URL: ' http://ollama:11434/v1/ ', MONETA_LOCAL_MODEL: ' qwen2.5:7b ' }),
    { origin: 'http://ollama:11434', baseUrl: 'http://ollama:11434/v1', model: 'qwen2.5:7b' });
  assert.equal(L.presetFromEnv({}), null);
  assert.equal(L.presetFromEnv({ MONETA_LOCAL_URL: 'http://ollama:11434/v1' }), null);
  for (const u of ['ollama:11434', 'nada', 'file:///etc/passwd', 'http://u:p@ollama/v1']) {
    assert.throws(() => L.presetFromEnv({ MONETA_LOCAL_URL: u, MONETA_LOCAL_MODEL: 'm' }), /Endereço inválido/);
  }
});

const PRESET = { baseUrl: 'http://ollama:11434/v1', model: 'qwen2.5:7b' };

test('seedPreset: adds the connection once and respects a deletion', () => {
  const d = { keys: [], settings: {} };
  const k = L.seedPreset(d, PRESET, null);
  assert.deepEqual([k.platform, k.key, k.secret], ['local', PRESET.baseUrl, PRESET.model]);
  assert.equal(d.settings.aiProvider, 'local');
  assert.equal(L.seedPreset(d, PRESET, 'local'), null);
  assert.equal(d.keys.length, 1);
  d.keys = [];
  assert.equal(L.seedPreset(d, PRESET, null), null);
  assert.equal(L.seedPreset(d, { ...PRESET, model: 'qwen3:8b' }, null), null);
  assert.equal(d.keys.length, 0);
});

test('seedPreset: keeps the provider and the keys already chosen', () => {
  const own = { id: 'a', platform: 'local', key: 'http://localhost:1234/v1', secret: 'x' };
  const d = { keys: [{ ...own }], activeKeys: { local: 'a' }, settings: { aiProvider: 'local' } };
  L.seedPreset(d, PRESET, 'anthropic');
  assert.equal(d.settings.aiProvider, 'anthropic');
  assert.deepEqual(d.keys[0], own);
  assert.deepEqual(d.activeKeys, { local: 'a' });
  const lost = { keys: [], settings: { aiProvider: 'gemini' } };
  L.seedPreset(lost, PRESET, null);
  assert.equal(lost.settings.aiProvider, 'gemini');
});

test('seedPreset: follows a new model unless the user edited the connection', () => {
  const d = { keys: [], settings: {} };
  const k = L.seedPreset(d, PRESET, null);
  const next = { ...PRESET, model: 'qwen3:8b' };
  assert.equal(L.seedPreset(d, next, 'anthropic'), k);
  assert.deepEqual([k.secret, k.label], ['qwen3:8b', 'Modelo local · qwen3:8b']);
  assert.equal(d.settings.aiProvider, 'local');
  k.secret = 'escolhido';
  assert.equal(L.seedPreset(d, PRESET, 'local'), null);
  assert.equal(k.secret, 'escolhido');
});

test('loadModel: asks Ollama to load the model and never rejects', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; }).on('end', () => { seen.push([req.method, req.url, JSON.parse(b)]); res.statusCode = 404; res.end('{}'); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${srv.address().port}`;
  await L.loadModel({ origin, model: 'm' });
  assert.deepEqual(seen, [['POST', '/api/generate', { model: 'm', stream: false }]]);
  await new Promise((r) => srv.close(r));
  await L.loadModel({ origin, model: 'm' });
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

const NAMES = new Set(['project_growth', 'get_overview']);
const LOG = '<tool_call>\n{"name": "project_growth", "arguments": {"initial": 13191.75, "monthly": 700, "annualRatePct": 5, "years": 8}}\n\n</tool_call>';
const ARGS = { initial: 13191.75, monthly: 700, annualRatePct: 5, years: 8 };

function streamRound(pieces, names = NAMES) {
  const st = L.createStreamState();
  const shown = [];
  for (const p of pieces) L.applyChunk(st, { choices: [{ delta: { content: p } }] }, (d) => shown.push(d));
  const calls = L.endRound(st, names, (d) => shown.push(d));
  return { calls, shown: shown.join(''), text: st.text };
}

test('parseTextCalls: Qwen/Hermes tags, with or without opener or closer', () => {
  for (const t of [LOG, LOG.replace('<tool_call>', ''), LOG.replace('</tool_call>', '')]) {
    assert.deepEqual(L.parseTextCalls(t, NAMES), { calls: [{ name: 'project_growth', input: ARGS }], text: '' });
  }
  const two = 'Vou ver.\n<tool_call>{"name":"get_overview","arguments":{}}</tool_call>\n<tool_call>{"name":"project_growth","arguments":{"years":1}}</tool_call>';
  assert.deepEqual(L.parseTextCalls(two, NAMES), { calls: [{ name: 'get_overview', input: {} }, { name: 'project_growth', input: { years: 1 } }], text: 'Vou ver.' });
});

test('parseTextCalls: bare JSON, fenced block, parameters and string arguments', () => {
  const r = { calls: [{ name: 'project_growth', input: { years: 5 } }], text: '' };
  assert.deepEqual(L.parseTextCalls(' {"name":"project_growth","arguments":{"years":5}} ', NAMES), r);
  assert.deepEqual(L.parseTextCalls('```json\n{"name":"project_growth","parameters":{"years":5}}\n```', NAMES), r);
  assert.deepEqual(L.parseTextCalls('{"name":"project_growth","arguments":"{\\"years\\":5}"}', NAMES), r);
});

test('parseTextCalls: unknown tools and normal text are left alone', () => {
  assert.equal(L.parseTextCalls('<tool_call>{"name":"rm_rf","arguments":{}}</tool_call>', NAMES), null);
  assert.equal(L.parseTextCalls('{"name":"rm_rf","arguments":{}}', NAMES), null);
  assert.equal(L.parseTextCalls('O teu património é 1.000 €.', NAMES), null);
  assert.equal(L.parseTextCalls('Exemplo: {"name":"get_overview"} no meio do texto', NAMES), null);
  assert.equal(L.parseTextCalls('{"name":"project_growth","arguments":"{oops"}', NAMES), null);
});

test('endRound: tool call text split across chunks is hidden and run', () => {
  const pieces = ['<to', 'ol_', 'call>\n{"na', 'me": "project_growth", "arguments": {"initial": 13191.75, "monthly": 700, "annualRatePct": 5, "years": 8}}\n\n</tool', '_call>'];
  const r = streamRound(pieces);
  assert.equal(r.shown, '');
  assert.equal(r.text, '');
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'project_growth');
  assert.deepEqual(r.calls[0].input, ARGS);
  assert.ok(r.calls[0].id);
  const lead = streamRound(['Vou calcular. <tool', '_call>{"name":"get_overview","arguments":{}}</tool_call>']);
  assert.equal(lead.shown, 'Vou calcular. ');
  assert.deepEqual(lead.calls.map((c) => c.name), ['get_overview']);
  const bare = streamRound(['{"', 'name": "get_overview", "arguments": {}}']);
  assert.equal(bare.shown, '');
  assert.equal(bare.calls.length, 1);
});

test('endRound: normal text streams as is and unknown calls are flushed', () => {
  const r = streamRound(['Olá, ', 'tens 1.000 €.']);
  assert.equal(r.shown, 'Olá, tens 1.000 €.');
  assert.deepEqual(r.calls, []);
  const u = streamRound(['<tool_call>{"name":"rm_rf","arguments":{}}</tool_call>']);
  assert.equal(u.shown, '<tool_call>{"name":"rm_rf","arguments":{}}</tool_call>');
  assert.deepEqual(u.calls, []);
  const off = streamRound([LOG], null);
  assert.equal(off.shown, LOG);
  assert.deepEqual(off.calls, []);
});
