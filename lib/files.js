// Leitura e escrita seguras dos ficheiros que não se podem perder (dados, cofre, histórico).
const fs = require('fs');
const path = require('path');

const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE', 'EIO', 'UNKNOWN']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const stamp = (d) => `${localDay(d)}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Antivírus, OneDrive e editores prendem o ficheiro por instantes
function retry(fn, tries, wait) {
  for (let i = 1; ; i++) {
    try { return fn(); } catch (e) {
      if (i >= tries || !BUSY.has(e.code)) throw e;
      pause(wait);
    }
  }
}

// Conteúdo em bytes, ou null se o ficheiro não existir. Qualquer outra falha é um erro.
function readRaw(file, { tries = 10, wait = 200 } = {}) {
  try { return retry(() => fs.readFileSync(file), tries, wait); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// Objeto JSON, ou null se o conteúdo não servir
function parseObject(raw, valid = () => true) {
  try {
    const v = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    return isObject(v) && valid(v) ? v : null;
  } catch { return null; }
}

function writeSynced(file, content, flag) {
  const fd = fs.openSync(file, flag, 0o600);
  try {
    if (process.platform !== 'win32') fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

function writeAtomic(file, content) {
  const tmp = file + '.tmp';
  writeSynced(tmp, content, 'w');
  retry(() => fs.renameSync(tmp, file), 5, 50);
  if (process.platform === 'win32') return;
  try { const fd = fs.openSync(path.dirname(file), 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch {}
}

// Guarda os bytes danificados ao lado do original, sem nunca substituir um ficheiro que já exista
function preserveDamaged(file, raw, now = new Date()) {
  const base = `${path.basename(file, '.json')}-danificado-${stamp(now)}`;
  for (let i = 1; ; i++) {
    const name = `${base}${i > 1 ? '-' + i : ''}.json`, target = path.join(path.dirname(file), name);
    try { writeSynced(target, raw, 'wx'); return name; } catch (e) {
      if (e.code === 'EEXIST') continue;
      try { fs.unlinkSync(target); } catch {}
      throw e;
    }
  }
}

module.exports = { isObject, localDay, readRaw, parseObject, writeAtomic, preserveDamaged };
