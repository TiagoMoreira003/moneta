// Ficheiro de dados: leitura segura, cópias diárias e recuperação quando o ficheiro está danificado.
const fs = require('fs');
const path = require('path');
const { isObject, localDay, readRaw, parseObject, writeAtomic, preserveDamaged } = require('./files');
const { persistKey } = require('./secrets');

const KEEP = 7;
const COPY_RE = /^patrimonio-(\d{4}-\d{2}-\d{2})\.json$/;

// As cópias nunca levam segredos. O modelo local não tem nenhum: fica com o endereço e o modelo.
function withoutSecrets(d) {
  const { recovery, ...out } = structuredClone(d);
  if (out.keys) out.keys = out.keys.map((k) => {
    if (k.platform === 'local') return k;
    const { stored } = k, { key, secret, ...rest } = persistKey({ ...k, stored: 'copia' });
    if (stored) rest.stored = stored; else delete rest.stored;
    return rest;
  });
  if (isObject(out.settings?.t212)) { out.settings.t212.key = ''; out.settings.t212.secret = ''; }
  return out;
}

const validData = (d) => ['assets', 'history', 'keys', 'goals'].every((f) => d[f] == null || Array.isArray(d[f]))
  && (d.keys || []).every(isObject) && (d.settings == null || isObject(d.settings));

class StoreError extends Error {}

function open({ file, backups = path.join(path.dirname(file), 'backups'), now = () => new Date(), log = console, readRetry } = {}) {
  let last = null;        // último estado bom gravado, antes da próxima alteração
  let day = null, base = null, done = false, warned = false;
  let ownDay = null;      // dia em que não havia estado anterior: a cópia desse dia acompanha as gravações

  const copyFile = (d) => path.join(backups, `patrimonio-${d}.json`);
  function copies() {
    try { return fs.readdirSync(backups).map((f) => COPY_RE.exec(f)?.[1]).filter(Boolean).sort().reverse(); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  function newestCopy() {
    let list = [];
    try { list = copies(); } catch (e) { log.warn('[dados] não foi possível ler a pasta das cópias:', e.message); }
    for (const d of list) {
      try {
        const raw = readRaw(copyFile(d), readRetry), v = raw && parseObject(raw, validData);
        if (v) return { date: d, value: v };
        log.warn(`[dados] a cópia de ${d} não é válida.`);
      } catch (e) { log.warn(`[dados] não foi possível ler a cópia de ${d}:`, e.message); }
    }
    return null;
  }

  // Devolve os dados guardados, ou null na primeira utilização
  function load() {
    let raw;
    try { raw = readRaw(file, readRetry); } catch (e) {
      throw new StoreError(`Não foi possível ler os teus dados em ${file} (${e.code || e.message}). Nada foi alterado. Fecha outros programas que possam estar a usar o ficheiro, confirma as permissões e volta a abrir a Moneta.`);
    }
    if (raw === null) return null;
    const value = parseObject(raw, validData);
    if (value) { last = value; return structuredClone(value); }

    const at = now();
    let damagedFile;
    try { damagedFile = preserveDamaged(file, raw, at); } catch (e) {
      throw new StoreError(`O ficheiro de dados ${file} está danificado e não foi possível guardar uma cópia dele (${e.code || e.message}). Nada foi alterado. Liberta espaço no disco ou confirma as permissões da pasta e volta a abrir a Moneta.`);
    }
    const copy = newestCopy();
    const restored = { ...(copy?.value || {}), recovery: { at: at.toISOString(), restoredFrom: copy?.date || null, damagedFile } };
    try { writeAtomic(file, JSON.stringify(restored, null, 2)); } catch (e) {
      throw new StoreError(`O ficheiro de dados estava danificado e não foi possível gravar a recuperação em ${file} (${e.code || e.message}). O original está guardado em ${damagedFile}.`);
    }
    log.warn(`[dados] o ficheiro estava danificado e ficou guardado em ${damagedFile}. ${copy ? `Foi reposta a cópia de ${copy.date}.` : 'Não havia nenhuma cópia válida: a app começou vazia.'}`);
    if (copy) last = restored;
    return structuredClone(restored);
  }

  function dailyCopy(previous, current) {
    const today = localDay(now());
    if (day !== today) { day = today; base = previous; done = false; warned = false; ownDay = null; }
    if (done) return;
    try {
      const target = copyFile(today);
      if (ownDay !== today && fs.existsSync(target)) { done = true; base = null; return; }
      fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
      writeAtomic(target, JSON.stringify(withoutSecrets(base || current), null, 2));
      if (base) { done = true; base = null; } else ownDay = today;
      for (const d of copies().slice(KEEP)) fs.unlinkSync(copyFile(d));
    } catch (e) {
      if (!warned) log.warn('[dados] não foi possível fazer a cópia de segurança de hoje:', e.message);
      warned = true;
    }
  }

  function save(value) {
    const text = JSON.stringify(value, null, 2);
    writeAtomic(file, text);
    const previous = last;
    last = JSON.parse(text);
    dailyCopy(previous, last);
  }

  return { load, save };
}

module.exports = { open, StoreError, withoutSecrets };
