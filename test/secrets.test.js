const test = require('node:test');
const assert = require('node:assert');
const { encode, decode, persistKey, stripPlain, open } = require('../lib/secrets');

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
