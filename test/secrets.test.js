const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { encode, decode, persistKey, stripPlain, open, dpapi, works } = require('../lib/secrets');

test('encode e decode devolvem a chave e o segredo', () => {
  const v = { key: 'abc:"ção"', secret: 'x y\nz' };
  assert.deepStrictEqual(decode(encode(v)), v);
  assert.match(encode(v), /^[A-Za-z0-9+/=]+$/);
  assert.deepStrictEqual(decode(encode({ key: 'k' })), { key: 'k', secret: '' });
});

test('persistKey tira a chave e o segredo quando estão no cofre', () => {
  const k = { id: '1', platform: 'trading212', label: 'P', key: 'ABCDEFGH1234', secret: 's', stored: 'dpapi' };
  const p = persistKey(k);
  assert.strictEqual(p.key, undefined);
  assert.strictEqual(p.secret, undefined);
  assert.strictEqual(p.hint, '1234');
  assert.strictEqual(p.hasSecret, true);
  assert.strictEqual(k.key, 'ABCDEFGH1234');
});

test('persistKey mantém a dica quando a chave não foi lida do cofre', () => {
  const p = persistKey({ id: '1', key: '', secret: '', stored: 'keychain', hint: '9999', hasSecret: true });
  assert.strictEqual(p.hint, '9999');
  assert.strictEqual(p.hasSecret, true);
});

test('persistKey guarda tudo no ficheiro sem cofre', () => {
  const p = persistKey({ id: '1', key: 'k', secret: 's', stored: 'file', hint: 'old' });
  assert.strictEqual(p.key, 'k');
  assert.strictEqual(p.secret, 's');
  assert.strictEqual(p.hint, undefined);
});

test('stripPlain limpa as chaves que estão no cofre pelo id ou pelo valor', () => {
  const d = { keys: [{ id: 'a', key: 'k1', secret: 's1' }, { id: 'old', key: 'k3', secret: 's' }, { id: 'b', key: 'k2' }],
    settings: { t212: { key: 'k3', secret: 'x' } } };
  const vaulted = [{ id: 'a', key: 'k1' }, { id: 'c', key: 'k3' }];
  assert.deepStrictEqual(stripPlain(d, vaulted), { changed: true, left: 1 });
  assert.strictEqual(d.keys[0].key, undefined);
  assert.strictEqual(d.keys[1].secret, undefined);
  assert.strictEqual(d.keys[2].key, 'k2');
  assert.strictEqual(d.settings.t212.key, '');
  assert.deepStrictEqual(stripPlain(d, vaulted), { changed: false, left: 1 });
});

test('MONETA_SECRET_STORE=file usa o ficheiro de dados', () => {
  const s = open('.', 'file');
  assert.strictEqual(s.kind, 'file');
  assert.strictEqual(s.loadAll(['x']).size, 0);
});

test('persistKey mantém a dica de uma chave do ficheiro reposta sem segredos', () => {
  const p = persistKey({ id: '1', stored: 'file', hint: '1234', hasSecret: true });
  assert.strictEqual(p.hint, '1234');
  assert.strictEqual(p.hasSecret, true);
});

// Cofre do Windows com uma cifra a fingir: corre em qualquer sistema
const flip = (op, items) => Object.fromEntries(Object.entries(items).map(([id, v]) => [id, [...v].reverse().join('')]));
function vaultIn(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moneta-cofre-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const warnings = [];
  const make = () => dpapi(dir, { crypt: flip, log: { warn: (m) => warnings.push(m) }, readRetry: { tries: 2, wait: 5 } });
  return { dir, file: path.join(dir, 'segredos.dpapi.json'), make, warnings };
}
const K = { key: 'FICT', secret: 's' };

test('cofre: guarda, devolve e apaga; o teste de arranque não toca no ficheiro', (t) => {
  const { dir, file, make } = vaultIn(t);
  assert.strictEqual(works(make()), true);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  make().setMany([['a', K], ['b', K]]);
  make().del('b');
  const before = fs.readFileSync(file, 'utf8');
  assert.strictEqual(works(make()), true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.deepStrictEqual([...make().loadAll(['a', 'b'])], [['a', K]]);
});

test('cofre danificado: é posto de lado antes de escrever', (t) => {
  const { dir, file, make, warnings } = vaultIn(t);
  fs.writeFileSync(file, '{"a": "xx');
  assert.strictEqual(works(make()), true);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"a": "xx');
  make().setMany([['b', K]]);
  const aside = fs.readdirSync(dir).filter((f) => f.includes('danificado'));
  assert.strictEqual(aside.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), '{"a": "xx');
  assert.strictEqual(warnings.length, 1);
  assert.deepStrictEqual(make().loadAll(['b']).get('b'), K);
});

test('cofre ilegível: dá erro e nunca é substituído', (t) => {
  const { dir, file, make } = vaultIn(t);
  make().setMany([['a', K]]);
  const before = fs.readFileSync(file, 'utf8'), real = fs.readFileSync;
  const m = t.mock.method(fs, 'readFileSync', (f, ...r) => {
    if (f === file) throw Object.assign(new Error('preso'), { code: 'EBUSY' });
    return real(f, ...r);
  });
  assert.strictEqual(works(make()), true); // continua a ser o cofre usado
  assert.throws(() => make().loadAll(['a']), /preso/);
  assert.throws(() => make().setMany([['b', K]]), /preso/);
  assert.throws(() => make().del('a'), /preso/);
  m.mock.restore();
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.deepStrictEqual(fs.readdirSync(dir), ['segredos.dpapi.json']);
});
