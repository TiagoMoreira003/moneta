const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../lib/store');

const quiet = { warn() {}, log() {} };
function setup(t, start = '2026-12-06T10:00:00') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moneta-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'patrimonio.json'), backups = path.join(dir, 'backups');
  const clock = { now: new Date(start) };
  const open = (o = {}) => store.open({ file, now: () => clock.now, log: quiet, readRetry: { tries: 2, wait: 5 }, ...o });
  return { dir, file, backups, clock, open, copies: () => (fs.existsSync(backups) ? fs.readdirSync(backups).sort() : []),
    damaged: () => fs.readdirSync(dir).filter((f) => f.includes('danificado')), read: (f) => JSON.parse(fs.readFileSync(f, 'utf8')) };
}
const asset = (name) => ({ assets: [{ id: name, name }] });

test('sem ficheiro começa vazio, sem criar nada', (t) => {
  const s = setup(t);
  assert.equal(s.open().load(), null);
  assert.deepEqual(fs.readdirSync(s.dir), []);
});

test('aceita um ficheiro com BOM do Bloco de notas', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.file, '\uFEFF' + JSON.stringify(asset('a')));
  assert.equal(s.open().load().assets[0].name, 'a');
  assert.deepEqual(s.damaged(), []);
});

test('a cópia do dia guarda o estado anterior às alterações desse dia', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.file, JSON.stringify(asset('ontem')));
  const db = s.open();
  db.load();
  db.save(asset('hoje 1'));
  db.save(asset('hoje 2'));
  const copy = path.join(s.backups, 'patrimonio-2026-12-06.json');
  assert.equal(s.read(copy).assets[0].name, 'ontem');
  s.clock.now = new Date('2026-12-07T00:01:00');
  db.save(asset('amanhã'));
  assert.equal(s.read(path.join(s.backups, 'patrimonio-2026-12-07.json')).assets[0].name, 'hoje 2');
  assert.equal(s.read(s.file).assets[0].name, 'amanhã');
});

test('no primeiro dia, sem estado anterior, a cópia acompanha as gravações', (t) => {
  const s = setup(t);
  const db = s.open();
  db.load();
  db.save(asset('1'));
  db.save(asset('2'));
  assert.equal(s.read(path.join(s.backups, 'patrimonio-2026-12-06.json')).assets[0].name, '2');
});

test('ficheiro cortado a meio: repõe a cópia válida mais recente e guarda o original', (t) => {
  const s = setup(t);
  fs.mkdirSync(s.backups);
  fs.writeFileSync(path.join(s.backups, 'patrimonio-2026-12-03.json'), JSON.stringify(asset('dia 3')));
  fs.writeFileSync(path.join(s.backups, 'patrimonio-2026-12-04.json'), JSON.stringify(asset('dia 4')));
  fs.writeFileSync(path.join(s.backups, 'patrimonio-2026-12-05.json'), '{"assets": [');
  const broken = JSON.stringify(asset('x')).slice(0, 12);
  fs.writeFileSync(s.file, broken);
  const d = s.open().load();
  assert.equal(d.assets[0].name, 'dia 4');
  assert.equal(d.recovery.restoredFrom, '2026-12-04');
  assert.deepEqual(s.damaged(), [d.recovery.damagedFile]);
  assert.equal(fs.readFileSync(path.join(s.dir, d.recovery.damagedFile), 'utf8'), broken);
  // O aviso sobrevive a um reinício, mas não entra nas cópias
  const again = s.open();
  assert.deepEqual(again.load().recovery, d.recovery);
  again.save({ ...d, extra: 1 });
  const copy = s.read(path.join(s.backups, 'patrimonio-2026-12-06.json'));
  assert.equal(copy.recovery, undefined);
  assert.equal(copy.assets[0].name, 'dia 4');
});

test('danificado e sem cópias: guarda o original e começa vazio', (t) => {
  for (const content of ['', '\0\0\0\0', '[1,2]', 'null', '"x"', '{"assets": {}}']) {
    const s = setup(t);
    fs.writeFileSync(s.file, content);
    const d = s.open().load();
    assert.deepEqual(Object.keys(d), ['recovery']);
    assert.equal(d.recovery.restoredFrom, null);
    assert.equal(fs.readFileSync(path.join(s.dir, d.recovery.damagedFile), 'utf8'), content);
    assert.deepEqual(s.read(s.file), d);
  }
});

test('dois ficheiros danificados no mesmo segundo não se substituem', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.file, 'um'); s.open().load();
  fs.writeFileSync(s.file, 'dois'); s.open().load();
  assert.deepEqual(s.damaged().map((f) => fs.readFileSync(path.join(s.dir, f), 'utf8')).sort(), ['dois', 'um']);
});

test('se não consegue guardar o danificado, sai sem escrever nada', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.file, 'estragado');
  const real = fs.openSync;
  t.mock.method(fs, 'openSync', (f, ...a) => {
    if (String(f).includes('danificado')) throw Object.assign(new Error('cheio'), { code: 'ENOSPC' });
    return real(f, ...a);
  });
  assert.throws(() => s.open().load(), store.StoreError);
  assert.equal(fs.readFileSync(s.file, 'utf8'), 'estragado');
  assert.deepEqual(fs.readdirSync(s.dir), ['patrimonio.json']);
});

test('um ficheiro ilegível nunca dá dados vazios', (t) => {
  const s = setup(t);
  fs.mkdirSync(s.file); // ler uma pasta falha em todos os sistemas
  assert.throws(() => s.open().load(), store.StoreError);
});

test('um ficheiro preso por instantes lê-se à segunda', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.file, JSON.stringify(asset('a')));
  const real = fs.readFileSync;
  let fails = 1;
  t.mock.method(fs, 'readFileSync', (...a) => {
    if (fails-- > 0) throw Object.assign(new Error('preso'), { code: 'EBUSY' });
    return real(...a);
  });
  assert.equal(s.open().load().assets[0].name, 'a');
  fails = 99;
  assert.throws(() => s.open().load(), /EBUSY/);
});

test('ficam as 7 cópias mais recentes e outros ficheiros não são apagados', (t) => {
  const s = setup(t, '2026-11-27T12:00:00');
  const db = s.open();
  db.load();
  db.save(asset('0'));
  fs.writeFileSync(path.join(s.backups, 'nota.txt'), 'minha');
  for (let i = 0; i < 9; i++) {
    s.clock.now = new Date(s.clock.now.getTime() + 86_400_000);
    db.save(asset(String(i + 1)));
  }
  assert.deepEqual(s.copies(), ['nota.txt', ...Array.from({ length: 7 }, (_, i) => `patrimonio-2026-${i < 1 ? '11-30' : '12-0' + i}.json`)]);
});

test('depois de uma recuperação falhada só sai uma cópia por dia, e nunca a de hoje', (t) => {
  const s = setup(t);
  fs.mkdirSync(s.backups);
  for (const d of ['01', '02', '03', '04', '05', '06']) fs.writeFileSync(path.join(s.backups, `patrimonio-2026-12-${d}.json`), 'ilegível ' + d);
  fs.writeFileSync(s.file, 'x');
  for (let i = 0; i < 3; i++) { const db = s.open(); const d = db.load(); db.save(d); db.save(d); }
  assert.equal(s.copies().length, 6);
  assert.equal(fs.readFileSync(path.join(s.backups, 'patrimonio-2026-12-06.json'), 'utf8'), 'ilegível 06');
});

test('uma cópia que falha não impede a gravação', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.backups, 'um ficheiro no lugar da pasta');
  const warnings = [];
  const db = s.open({ log: { warn: (...a) => warnings.push(a.join(' ')) } });
  db.load();
  db.save(asset('a'));
  db.save(asset('b'));
  assert.equal(s.read(s.file).assets[0].name, 'b');
  assert.equal(warnings.length, 1);
});

test('as cópias não levam segredos', (t) => {
  const s = setup(t);
  fs.writeFileSync(s.file, JSON.stringify({
    keys: [
      { id: '1', platform: 'ibkr', key: 'TOKEN-FICT-1234', secret: 'SEGREDO-FICT', stored: 'file' },
      { id: '2', platform: 'trading212', key: 'ANTIGA-FICT-5678', secret: '' },
      { id: '3', platform: 'gemini', hint: '9999', hasSecret: false, stored: 'dpapi' },
      { id: '4', platform: 'local', key: 'http://localhost:11434/v1', secret: 'modelo', stored: 'file' },
    ],
    settings: { t212: { key: 'LEGADA-FICT', secret: 'LEGADO-FICT', env: 'demo' } },
  }));
  const db = s.open();
  db.save(db.load());
  const file = path.join(s.backups, 'patrimonio-2026-12-06.json'), copy = s.read(file);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /FICT/);
  assert.deepEqual(copy.keys, [
    { id: '1', platform: 'ibkr', stored: 'file', hint: '1234', hasSecret: true },
    { id: '2', platform: 'trading212', hint: '5678', hasSecret: false },
    { id: '3', platform: 'gemini', hint: '9999', hasSecret: false, stored: 'dpapi' },
    { id: '4', platform: 'local', key: 'http://localhost:11434/v1', secret: 'modelo', stored: 'file' },
  ]);
  assert.deepEqual(copy.settings.t212, { key: '', secret: '', env: 'demo' });
  assert.match(fs.readFileSync(s.file, 'utf8'), /TOKEN-FICT-1234/);
});

test('ficheiros só para o dono', { skip: process.platform === 'win32' }, (t) => {
  const s = setup(t);
  fs.writeFileSync(s.file, 'x', { mode: 0o644 });
  const db = s.open(), d = db.load();
  db.save(d);
  for (const f of [s.file, path.join(s.dir, d.recovery.damagedFile), path.join(s.backups, s.copies()[0])]) assert.equal(fs.statSync(f).mode & 0o777, 0o600);
});
