// Cofre das chaves API: guarda a chave e o segredo no cofre do sistema operativo.
// O segredo passa sempre pelo stdin da ferramenta do sistema, nunca pela linha de comandos.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const SERVICE = 'Moneta';
const LABELS = {
  dpapi: 'Proteção de dados do Windows (DPAPI)',
  keychain: 'Porta-chaves do macOS',
  libsecret: 'Cofre de segredos do sistema (libsecret)',
  file: 'Ficheiro de dados, sem proteção',
};

const encode = (v) => Buffer.from(JSON.stringify({ key: v.key || '', secret: v.secret || '' }), 'utf8').toString('base64');
function decode(s) {
  const v = JSON.parse(Buffer.from(String(s).trim(), 'base64').toString('utf8'));
  return { key: String(v.key || ''), secret: String(v.secret || '') };
}

// Versão da chave para o ficheiro de dados: sem chave nem segredo quando estão no cofre
function persistKey(k) {
  if (!k.stored || k.stored === 'file') { const { hint, hasSecret, ...rest } = k; return rest; }
  const { key, secret, ...rest } = k;
  return { ...rest, hint: key ? key.slice(-4) : k.hint || '', hasSecret: key ? Boolean(secret) : Boolean(k.hasSecret) };
}

// Limpa uma cópia antiga dos dados (.bak): tira chave e segredo das chaves que já estão no cofre
// (pelo id ou pelo valor da chave). Devolve se mudou e quantas chaves em texto simples ficaram.
function stripPlain(d, vaulted) {
  const ids = new Set(vaulted.map((k) => k.id)), values = new Set(vaulted.map((k) => k.key).filter(Boolean));
  let changed = false, left = 0;
  for (const k of d.keys || []) {
    if (!k.key && !k.secret) continue;
    if (ids.has(k.id) || values.has(k.key)) { delete k.key; delete k.secret; changed = true; } else left++;
  }
  const t = d.settings?.t212;
  if (t && (t.key || t.secret)) {
    if (values.has(t.key)) { t.key = ''; t.secret = ''; changed = true; } else left++;
  }
  return { changed, left };
}

function run(cmd, args, input) {
  const r = spawnSync(cmd, args, { input, encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} terminou com código ${r.status}: ${String(r.stderr || '').trim().split('\n')[0]}`);
  return r.stdout;
}

// ---------- Windows: DPAPI (âmbito do utilizador) num ficheiro à parte ----------
const PS_DPAPI = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json
$ent = [Text.Encoding]::UTF8.GetBytes('Moneta')
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$out = @{}
foreach ($p in $req.items.PSObject.Properties) {
  $b = [Convert]::FromBase64String($p.Value)
  if ($req.op -eq 'protect') { $r = [Security.Cryptography.ProtectedData]::Protect($b, $ent, $scope) }
  else { $r = [Security.Cryptography.ProtectedData]::Unprotect($b, $ent, $scope) }
  $out[$p.Name] = [Convert]::ToBase64String($r)
}
[Console]::Out.Write(($out | ConvertTo-Json -Compress))
`;
function dpapi(dir) {
  const file = path.join(dir, 'segredos.dpapi.json');
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(PS_DPAPI, 'utf16le').toString('base64');
  const call = (op, items) => {
    if (!Object.keys(items).length) return {};
    const out = run(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], JSON.stringify({ op, items }));
    return JSON.parse(out.trim() || '{}');
  };
  const readFile = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const writeFile = (o) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(o, null, 2)); fs.renameSync(tmp, file); };
  return {
    kind: 'dpapi', file,
    loadAll(ids) {
      const all = readFile(), items = {};
      for (const id of ids) if (all[id]) items[id] = all[id];
      const plain = call('unprotect', items), out = new Map();
      for (const [id, v] of Object.entries(plain)) out.set(id, decode(v));
      return out;
    },
    setMany(entries) {
      const items = {};
      for (const [id, v] of entries) items[id] = encode(v);
      const blobs = call('protect', items);
      writeFile({ ...readFile(), ...blobs });
    },
    del(id) { const all = readFile(); if (id in all) { delete all[id]; writeFile(all); } },
  };
}

// ---------- macOS: porta-chaves (security -i lê os comandos do stdin) ----------
function keychain() {
  const exe = '/usr/bin/security';
  const get = (id) => { try { return decode(run(exe, ['find-generic-password', '-s', SERVICE, '-a', id, '-w'])); } catch { return null; } };
  return {
    kind: 'keychain',
    loadAll(ids) { const out = new Map(); for (const id of ids) { const v = get(id); if (v) out.set(id, v); } return out; },
    setMany(entries) {
      const lines = entries.map(([id, v]) => `add-generic-password -U -s ${SERVICE} -a ${id} -w ${encode(v)}`);
      run(exe, ['-i'], lines.join('\n') + '\n');
    },
    del(id) { try { run(exe, ['delete-generic-password', '-s', SERVICE, '-a', id]); } catch {} },
  };
}

// ---------- Linux: secret-tool (libsecret) ----------
function libsecret() {
  const exe = 'secret-tool';
  const attrs = (id) => ['service', SERVICE, 'account', id];
  const get = (id) => { try { const s = run(exe, ['lookup', ...attrs(id)]); return s.trim() ? decode(s) : null; } catch { return null; } };
  return {
    kind: 'libsecret',
    loadAll(ids) { const out = new Map(); for (const id of ids) { const v = get(id); if (v) out.set(id, v); } return out; },
    setMany(entries) { for (const [id, v] of entries) run(exe, ['store', `--label=${SERVICE} ${id}`, ...attrs(id)], encode(v)); },
    del(id) { try { run(exe, ['clear', ...attrs(id)]); } catch {} },
  };
}

const fileStore = () => ({ kind: 'file', loadAll: () => new Map(), setMany() {}, del() {} });

// Confirma que o cofre guarda e devolve um valor antes de confiar nele
function works(store) {
  const id = 'moneta-teste-' + process.pid;
  try {
    store.setMany([[id, { key: 'teste', secret: 'ok' }]]);
    const v = store.loadAll([id]).get(id);
    return v?.key === 'teste' && v.secret === 'ok';
  } catch {
    return false;
  } finally {
    try { store.del(id); } catch {}
  }
}

function open(dir, forced = process.env.MONETA_SECRET_STORE) {
  const candidates = forced === 'file' ? []
    : process.platform === 'win32' ? [() => dpapi(dir)]
    : process.platform === 'darwin' ? [keychain]
    : [libsecret];
  for (const make of candidates) {
    const s = make();
    if (works(s)) return { ...s, label: LABELS[s.kind] };
    console.warn(`[cofre] ${LABELS[s.kind]} indisponível; as chaves ficam no ficheiro de dados.`);
  }
  return { ...fileStore(), label: LABELS.file };
}

module.exports = { open, encode, decode, persistKey, stripPlain, LABELS };
