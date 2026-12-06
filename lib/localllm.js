'use strict';

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');

const BAD_URL = 'Endereço inválido. Usa algo como http://localhost:11434/v1 (Ollama) ou http://localhost:1234/v1 (LM Studio).';
const NOT_LOCAL = 'Por segurança, o modelo local só pode estar neste computador ou na rede de casa (localhost, 127.0.0.1, 192.168.x.x, 10.x.x.x, 172.16 a 172.31 ou *.local).';

function privateIPv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// Só servidores neste computador ou na rede local: nada sai para a internet
function normalizeBaseUrl(raw, trustedOrigin) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error(BAD_URL); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error(BAD_URL);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const ok = host === 'localhost' || host.endsWith('.local') || host === '::1'
    || (net.isIPv4(host) && privateIPv4(host)) || u.origin === trustedOrigin;
  if (!ok) throw new Error(NOT_LOCAL);
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

function presetFromEnv(env) {
  const url = String(env.MONETA_LOCAL_URL || '').trim(), model = String(env.MONETA_LOCAL_MODEL || '').trim();
  if (!url || !model) return null;
  const origin = URL.canParse(url) ? new URL(url).origin : undefined;
  return { origin, baseUrl: normalizeBaseUrl(url, origin), model };
}

const presetLabel = (model) => `Modelo local · ${model}`;

function seedPreset(data, preset, provider) {
  const { baseUrl, model } = preset;
  const now = new Date().toISOString();
  const seed = data.settings.localSeed;
  if (!seed) {
    const k = { id: crypto.randomUUID(), platform: 'local', label: presetLabel(model), env: 'live', key: baseUrl, secret: model, createdAt: now, updatedAt: now };
    data.keys.push(k);
    data.settings.localSeed = { id: k.id, baseUrl, model };
    data.settings.aiProvider = provider || data.settings.aiProvider || 'local';
    return k;
  }
  const k = data.keys.find((x) => x.id === seed.id);
  if (!k || k.key !== seed.baseUrl || k.secret !== seed.model) return null;
  if (seed.baseUrl === baseUrl && seed.model === model) return null;
  if (k.label === presetLabel(seed.model)) k.label = presetLabel(model);
  Object.assign(k, { key: baseUrl, secret: model, updatedAt: now });
  Object.assign(seed, { baseUrl, model });
  return k;
}

function loadModel({ origin, model }) {
  return new Promise((resolve) => {
    const req = (origin.startsWith('https:') ? https : http).request(`${origin}/api/generate`,
      { method: 'POST', agent: false, headers: { 'Content-Type': 'application/json' } },
      (r) => { r.resume(); r.on('error', resolve); r.on('close', resolve); });
    req.on('error', resolve);
    req.end(JSON.stringify({ model, stream: false }));
  });
}

const toOpenAITools =(tools) => tools.map((t) => ({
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
  return { text: '', shown: 0, calls: [], finish: null, usage: null };
}

const OPEN_TAG = '<tool_call>';
const CALL_STARTS = ['{"name"', '```json', '```\n{', OPEN_TAG];

function visibleEnd(text) {
  const s = text.trimStart();
  if (!s || CALL_STARTS.some((m) => s.startsWith(m) || m.startsWith(s))) return 0;
  const i = text.indexOf(OPEN_TAG);
  if (i >= 0) return i;
  for (let k = Math.min(text.length, OPEN_TAG.length - 1); k > 0; k--) {
    if (OPEN_TAG.startsWith(text.slice(-k))) return text.length - k;
  }
  return text.length;
}

function textCall(raw, names) {
  let o;
  try { o = JSON.parse(raw.trim()); } catch { return null; }
  if (!o || typeof o !== 'object' || typeof o.name !== 'string' || !names.has(o.name)) return null;
  let input = o.arguments ?? o.parameters ?? {};
  if (typeof input === 'string') { try { input = input.trim() ? JSON.parse(input) : {}; } catch { return null; } }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  return { name: o.name, input };
}

// Modelos locais que escrevem a chamada da ferramenta como texto (Qwen/Hermes, JSON solto ou em bloco ```json)
function parseTextCalls(text, names) {
  const t = String(text || '');
  if (/<\/?tool_call>/.test(t)) {
    const calls = [];
    const rest = [];
    for (const part of t.split(/<\/?tool_call>/)) {
      if (!part.trim().startsWith('{')) { rest.push(part); continue; }
      const c = textCall(part, names);
      if (!c) return null;
      calls.push(c);
    }
    return calls.length ? { calls, text: rest.join('').trim() } : null;
  }
  const s = t.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(s);
  const c = textCall(fenced ? fenced[1] : s, names);
  return c ? { calls: [c], text: '' } : null;
}
function applyChunk(state, ev, onText) {
  if (ev.usage) state.usage = ev.usage;
  const ch = ev.choices?.[0];
  if (!ch) return;
  const d = ch.delta || ch.message || {};
  if (typeof d.content === 'string' && d.content) {
    state.text += d.content;
    const end = visibleEnd(state.text);
    if (end > state.shown) { onText?.(state.text.slice(state.shown, end)); state.shown = end; }
  }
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

function endRound(state, names, onText) {
  let calls = finishCalls(state);
  if (!calls.length && names?.size) {
    const p = parseTextCalls(state.text, names);
    if (p && p.text.startsWith(state.text.slice(0, state.shown).trim())) {
      calls = p.calls.map((c, i) => ({ id: `call_${i}_${Date.now()}`, ...c }));
      state.text = p.text;
      state.shown = Math.min(state.shown, p.text.length);
    }
  }
  if (state.text.length > state.shown) onText?.(state.text.slice(state.shown));
  state.shown = state.text.length;
  return calls;
}

module.exports = { normalizeBaseUrl, presetFromEnv, seedPreset, loadModel, toOpenAITools, toOpenAIMessages, assistantToolMessage, toolResultMessages, createStreamState, applyChunk, finishCalls, parseTextCalls, endRound };
