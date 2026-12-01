'use strict';

const net = require('net');

const BAD_URL = 'Endereço inválido. Usa algo como http://localhost:11434/v1 (Ollama) ou http://localhost:1234/v1 (LM Studio).';
const NOT_LOCAL = 'Por segurança, o modelo local só pode estar neste computador ou na rede de casa (localhost, 127.0.0.1, 192.168.x.x, 10.x.x.x, 172.16 a 172.31 ou *.local).';

function privateIPv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// Só servidores neste computador ou na rede local: nada sai para a internet
function normalizeBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error(BAD_URL); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error(BAD_URL);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const ok = host === 'localhost' || host.endsWith('.local') || host === '::1'
    || (net.isIPv4(host) && privateIPv4(host));
  if (!ok) throw new Error(NOT_LOCAL);
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

const toOpenAITools = (tools) => tools.map((t) => ({
  type: 'function', function: { name: t.name, description: t.description, parameters: t.schema },
}));

const toOpenAIMessages = (messages, system) => [
  { role: 'system', content: system },
  ...messages.map((m) => ({ role: m.role, content: m.content })),
];

const assistantToolMessage = (text, calls) => ({
  role: 'assistant', content: text || null,
  tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input || {}) } })),
});

const toolResultMessages = (results) => results.map((r) => ({
  role: 'tool', tool_call_id: r.id, content: JSON.stringify(r.result),
}));

// Junta os pedaços de um stream OpenAI (texto e tool_calls que chegam aos bocados)
function createStreamState() {
  return { text: '', calls: [], finish: null, usage: null };
}
function applyChunk(state, ev, onText) {
  if (ev.usage) state.usage = ev.usage;
  const ch = ev.choices?.[0];
  if (!ch) return;
  const d = ch.delta || ch.message || {};
  if (typeof d.content === 'string' && d.content) { state.text += d.content; onText?.(d.content); }
  for (const tc of d.tool_calls || []) {
    const i = Number.isInteger(tc.index) ? tc.index : state.calls.length;
    const c = (state.calls[i] ||= { id: null, name: '', args: '' });
    if (tc.id) c.id = tc.id;
    if (tc.function?.name) c.name += tc.function.name;
    if (tc.function?.arguments != null) c.args += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
  }
  if (ch.finish_reason) state.finish = ch.finish_reason;
}
function finishCalls(state) {
  return state.calls.filter((c) => c && c.name).map((c, i) => {
    let input = {};
    try { input = c.args.trim() ? JSON.parse(c.args) : {}; } catch {}
    return { id: c.id || `call_${i}_${Date.now()}`, name: c.name, input: input && typeof input === 'object' ? input : {} };
  });
}

module.exports = { normalizeBaseUrl, toOpenAITools, toOpenAIMessages, assistantToolMessage, toolResultMessages, createStreamState, applyChunk, finishCalls };
